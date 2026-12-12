import { paperEvent } from "./reliability-models";
import mongoose from "mongoose";
import { RuntimeControlModel } from "db/client";
import {
  DEFAULT_EXTRA_SLIPPAGE_BPS, DEFAULT_TAKER_FEE_BPS, MarketQuoteModel, PAPER_ASSETS,
  PaperAccountModel, PaperLimitOrderModel, QUANTITY_DECIMALS, USD_DECIMALS,
  configuredBps, decimalToScaled, divideRounded, ensurePaperAccount, notionalMicros,
  quoteIsFresh, scaledToDecimal, submitPaperFill,
  type KrakenQuote, type PaperAccountRecord, type PaperAsset, type PositionSide,
} from "./paper-portfolio";

export type LimitOrderInput = { requestKey?: string; userId: string; workflowId: string; asset: PaperAsset; side: PositionSide; quantity: string; limitPrice: string; reduceOnly: boolean };

function orderView(order: Record<string, any>) {
  return {
    id: String(order._id), workflowId: order.workflowId, asset: order.asset, side: order.side,
    quantity: scaledToDecimal(order.quantityAtoms, QUANTITY_DECIMALS),
    limitPrice: scaledToDecimal(order.limitPriceMicros, USD_DECIMALS),
    reduceOnly: order.reduceOnly, status: order.status, createdAt: order.createdAt,
    completedAt: order.completedAt ?? null, rejectReason: order.rejectReason ?? null,
    result: order.result ?? null,
  };
}

export async function listPaperLimitOrders(userId: string, workflowId: string) {
  const filter = { userId: new mongoose.Types.ObjectId(userId), workflowId };
  const [active, recent] = await Promise.all([
    PaperLimitOrderModel.find({ ...filter, status: { $in: ["open", "filling"] } }).sort({ createdAt: -1 }).lean(),
    PaperLimitOrderModel.find({ ...filter, status: { $in: ["filled", "cancelled", "rejected"] } }).sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  return [...active, ...recent].map(orderView);
}

export async function placePaperLimitOrder(input: LimitOrderInput) {
  if (input.requestKey) {
    const prior = await PaperLimitOrderModel.findOne({ userId: new mongoose.Types.ObjectId(input.userId), requestKey: input.requestKey }).lean();
    if (prior) {
      if (prior.asset !== input.asset || prior.side !== input.side || prior.quantityAtoms !== decimalToScaled(input.quantity, QUANTITY_DECIMALS).toString() || prior.limitPriceMicros !== decimalToScaled(input.limitPrice, USD_DECIMALS).toString() || prior.reduceOnly !== input.reduceOnly || prior.workflowId !== input.workflowId) throw new Error('Request ID already used for another order');
      return orderView(prior);
    }
  }
  if (!PAPER_ASSETS.includes(input.asset) || !["long", "short"].includes(input.side)) throw new Error("Unsupported paper market or side");
  if (!/^\d+(?:\.\d{1,8})?$/.test(input.quantity.trim()) || !/^\d+(?:\.\d{1,6})?$/.test(input.limitPrice.trim())) throw new Error("Quantity supports 8 decimals and limit price supports 6 decimals");
  const quantityAtoms = decimalToScaled(input.quantity, QUANTITY_DECIMALS);
  const limitMicros = decimalToScaled(input.limitPrice, USD_DECIMALS);
  if (quantityAtoms <= 0n || limitMicros <= 0n) throw new Error("Quantity and limit price must be positive");
  const quote = await MarketQuoteModel.findOne({ asset: input.asset }).select("capturedAt").lean();
  if (!quote || !quoteIsFresh(quote as Pick<KrakenQuote, "capturedAt">)) throw new Error("A fresh Kraken quote is required to place a paper limit order");
  const maxQuantity = decimalToScaled(process.env.MAX_ORDER_QUANTITY ?? "10", QUANTITY_DECIMALS, "down");
  const maxNotional = decimalToScaled(process.env.MAX_ORDER_NOTIONAL ?? "1000000", USD_DECIMALS, "down");
  const notional = notionalMicros(quantityAtoms, limitMicros, "up");
  if (notional <= 0n) throw new Error("Limit order notional is too small");
  if (quantityAtoms > maxQuantity || notional > maxNotional) throw new Error("Limit order exceeds the configured quantity or notional cap");
  const feeBps = configuredBps("PAPER_TAKER_FEE_BPS", DEFAULT_TAKER_FEE_BPS);
  const reserved = input.reduceOnly ? 0n : notional + divideRounded(notional * BigInt(feeBps), 10_000n, "up");
  await ensurePaperAccount(input.userId);
  const userObjectId = new mongoose.Types.ObjectId(input.userId);
  if (await PaperLimitOrderModel.countDocuments({ userId: userObjectId, workflowId: input.workflowId, status: { $in: ["open", "filling"] } }) >= 100) throw new Error("This workflow already has 100 open paper limit orders");
  const session = await mongoose.startSession();
  let created: Record<string, any> | null = null;
  try {
    await session.withTransaction(async () => {
      const account = await PaperAccountModel.findOne({ userId: userObjectId }).session(session).lean() as unknown as PaperAccountRecord | null;
      if (!account) throw new Error("Paper account is unavailable");
      if (!input.reduceOnly && account.entriesPaused) throw new Error("New entries are paused");
      if (input.reduceOnly) {
        const opposingSide = input.side === "long" ? "short" : "long";
        const position = account.positions.find((item) => item.asset === input.asset && item.side === opposingSide);
        if (!position || quantityAtoms > BigInt(position.quantityAtoms)) throw new Error("Reduce-only limit exceeds the opposing position");
        const existingExits = await PaperLimitOrderModel.find({ userId: userObjectId, cycleId: account.cycleId, asset: input.asset, side: input.side, reduceOnly: true, status: { $in: ["open", "filling"] } }).select("quantityAtoms").session(session).lean();
        const committedQuantity = existingExits.reduce((sum, order) => sum + BigInt(order.quantityAtoms), 0n);
        if (committedQuantity + quantityAtoms > BigInt(position.quantityAtoms)) throw new Error("Open reduce-only orders already cover the position size");
      }
      const positionReserved = account.positions.reduce((sum, item) => sum + BigInt(item.reservedMicros), 0n);
      const pendingReserved = BigInt(account.pendingOrderReservedMicros ?? "0");
      if (BigInt(account.cashMicros) - positionReserved - pendingReserved < reserved) throw new Error("Insufficient paper buying power for this limit order");
      const update = await PaperAccountModel.updateOne({ _id: account._id, version: account.version }, { $set: { pendingOrderReservedMicros: (pendingReserved + reserved).toString() }, $inc: { version: 1 } }, { session });
      if (update.matchedCount !== 1) throw new Error("Paper account changed; retry the order");
      await paperEvent(userObjectId, "orders", {}, session);
      const [order] = await PaperLimitOrderModel.create([{ requestKey: input.requestKey, userId: userObjectId, workflowId: input.workflowId, cycleId: account.cycleId, asset: input.asset, side: input.side, quantityAtoms: quantityAtoms.toString(), limitPriceMicros: limitMicros.toString(), reduceOnly: input.reduceOnly, reservedMicros: reserved.toString(), status: "open" }], { session });
      created = order.toObject();
    });
  } finally { await session.endSession(); }
  if (!created) throw new Error("Limit order was not created");
  return orderView(created);
}

export async function cancelPaperLimitOrder(userId: string, orderId: string) {
  const userObjectId = new mongoose.Types.ObjectId(userId);
  const session = await mongoose.startSession();
  let cancelled: Record<string, any> | null = null;
  try {
    await session.withTransaction(async () => {
      const order = await PaperLimitOrderModel.findOne({ _id: orderId, userId: userObjectId, status: "open" }).session(session).lean();
      if (!order) {
        const prior = await PaperLimitOrderModel.findOne({ _id: orderId, userId: userObjectId, status: 'cancelled' }).session(session).lean();
        if (prior) { cancelled = prior; return; }
        throw new Error("Order is already filling, filled, or unavailable");
      }
      const account = await PaperAccountModel.findOne({ userId: userObjectId, cycleId: order.cycleId }).session(session).lean() as unknown as PaperAccountRecord | null;
      if (!account) throw new Error("Paper account cycle changed");
      const pending = BigInt(account.pendingOrderReservedMicros ?? "0");
      const reserved = BigInt(order.reservedMicros);
      if (pending < reserved) throw new Error("Pending order reservation is inconsistent");
      const update = await PaperAccountModel.updateOne({ _id: account._id, version: account.version }, { $set: { pendingOrderReservedMicros: (pending - reserved).toString() }, $inc: { version: 1 } }, { session });
      if (update.matchedCount !== 1) throw new Error("Paper account changed; retry cancellation");
      await paperEvent(userObjectId, "orders", {}, session);
      const changed = await PaperLimitOrderModel.findOneAndUpdate({ _id: order._id, status: "open" }, { $set: { status: "cancelled", completedAt: new Date() } }, { session, returnDocument: "after" });
      if (!changed) throw new Error("Order started filling before cancellation");
      cancelled = changed.toObject();
    });
  } finally { await session.endSession(); }
  if (!cancelled) throw new Error("Cancellation did not complete");
  return orderView(cancelled);
}

export async function cancelOpenWorkflowLimitOrders(userId: string, workflowId: string) {
  const orders = await PaperLimitOrderModel.find({ userId: new mongoose.Types.ObjectId(userId), workflowId, status: "open" }).select("_id").lean();
  for (const order of orders) await cancelPaperLimitOrder(userId, String(order._id)).catch(() => undefined);
}

async function rejectClaimedOrder(order: Record<string, any>, reason: string) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const current = await PaperLimitOrderModel.findOne({ _id: order._id, status: "filling" }).session(session).lean();
      if (!current) return;
      const account = await PaperAccountModel.findOne({ userId: current.userId, cycleId: current.cycleId }).session(session).lean() as unknown as PaperAccountRecord | null;
      if (account) {
        const pending = BigInt(account.pendingOrderReservedMicros ?? "0");
        const reserved = BigInt(current.reservedMicros);
        if (pending < reserved) throw new Error("Pending order reservation is inconsistent");
        const updated = await PaperAccountModel.updateOne({ _id: account._id, version: account.version }, { $set: { pendingOrderReservedMicros: (pending - reserved).toString() }, $inc: { version: 1 } }, { session });
        if (updated.matchedCount !== 1) throw new Error("Paper account changed during order rejection");
      }
      await paperEvent(current.userId, "orders", {}, session);
      const updatedOrder = await PaperLimitOrderModel.updateOne({ _id: current._id, status: "filling" }, { $set: { status: "rejected", completedAt: new Date(), rejectReason: reason.slice(0, 240) } }, { session });
      if (updatedOrder.matchedCount !== 1) throw new Error("Limit order status changed during rejection");
    });
  } finally { await session.endSession(); }
}

export async function fillEligiblePaperLimitOrders() {
  await PaperLimitOrderModel.updateMany({ status: "filling", claimedAt: { $lt: new Date(Date.now() - 120_000) } }, { $set: { status: "open" }, $unset: { claimedAt: 1 } });
  if (process.env.TRADING_KILL_SWITCH === "true" || (await RuntimeControlModel.findById("trading").select("killSwitch").lean())?.killSwitch === true) return;
  const quotes = await MarketQuoteModel.find({ asset: { $in: PAPER_ASSETS } }).lean() as unknown as KrakenQuote[];
  const byAsset = new Map(quotes.filter((quote) => quoteIsFresh(quote)).map((quote) => [quote.asset, quote]));
  const openOrders = await PaperLimitOrderModel.find({ status: "open" }).sort({ createdAt: 1 }).lean();
  const slippageBps = configuredBps("PAPER_EXTRA_SLIPPAGE_BPS", DEFAULT_EXTRA_SLIPPAGE_BPS);
  for (const order of openOrders) {
    const quote = byAsset.get(order.asset as PaperAsset);
    if (!quote) continue;
    const reference = decimalToScaled(order.side === "long" ? quote.ask : quote.bid, USD_DECIMALS);
    const fillPrice = order.side === "long" ? divideRounded(reference * BigInt(10_000 + slippageBps), 10_000n, "up") : divideRounded(reference * BigInt(10_000 - slippageBps), 10_000n, "down");
    const limit = BigInt(order.limitPriceMicros);
    if (order.side === "long" ? fillPrice > limit : fillPrice < limit) continue;
    const claimed = await PaperLimitOrderModel.findOneAndUpdate({ _id: order._id, status: "open" }, { $set: { status: "filling", claimedAt: new Date() } }, { returnDocument: "after" });
    if (!claimed) continue;
    try {
      await submitPaperFill({ userId: String(order.userId), workflowId: order.workflowId, nodeId: `limit:${order._id}`, limitOrderId: String(order._id), asset: order.asset as PaperAsset, side: order.side as PositionSide, quantity: scaledToDecimal(order.quantityAtoms, QUANTITY_DECIMALS), reduceOnly: order.reduceOnly, guardPrice: scaledToDecimal(order.limitPriceMicros, USD_DECIMALS), quote });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Paper fill failed";
      if (/stale|changed concurrently|transaction|write conflict/i.test(message)) {
        await PaperLimitOrderModel.updateOne({ _id: order._id, status: "filling" }, { $set: { status: "open" }, $unset: { claimedAt: 1 } });
      } else {
        await rejectClaimedOrder(order, message);
      }
    }
  }
}
