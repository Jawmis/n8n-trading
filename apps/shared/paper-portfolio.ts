import mongoose, { Schema } from "mongoose";
import { paperEvent } from "./reliability-models";
import { ExecutionModel } from "db/client";

export const USD_DECIMALS = 6;
export const QUANTITY_DECIMALS = 8;
export const USD_SCALE = 10n ** BigInt(USD_DECIMALS);
export const QUANTITY_SCALE = 10n ** BigInt(QUANTITY_DECIMALS);
export const DEFAULT_STARTING_BALANCE_USD = "10000";
export const DEFAULT_TAKER_FEE_BPS = 80;
export const DEFAULT_EXTRA_SLIPPAGE_BPS = 10;
export const DEFAULT_PRICE_MAX_AGE_MS = 10_000;
export const PAPER_ASSETS = ["BTC", "ETH", "SOL"] as const;

export type PaperAsset = typeof PAPER_ASSETS[number];
export type PositionSide = "long" | "short";
export type KrakenQuote = {
  asset: PaperAsset;
  symbol: string;
  bid: string;
  ask: string;
  last: string;
  capturedAt: Date;
};

const PositionSchema = new Schema({
  asset: { type: String, required: true, enum: PAPER_ASSETS },
  side: { type: String, required: true, enum: ["long", "short"] },
  quantityAtoms: { type: String, required: true },
  entryNotionalMicros: { type: String, required: true },
  reservedMicros: { type: String, required: true },
}, { _id: false });

const PaperAccountSchema = new Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true, ref: "Users" },
  cycleId: { type: String, required: true },
  seedMicros: { type: String, required: true },
  cashMicros: { type: String, required: true },
  realizedPnlMicros: { type: String, required: true },
  feesPaidMicros: { type: String, required: true },
  pendingOrderReservedMicros: { type: String, required: true, default: "0" },
  entriesPaused: { type: Boolean, default: true },
  pauseReason: { type: String },
  reconciliationErrors: { type: [String], default: [] },
  positions: { type: [PositionSchema], default: [] },
  version: { type: Number, required: true, default: 0 },
}, { timestamps: true });

const PaperLedgerSchema = new Schema({
  eventId: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: "Users" },
  cycleId: { type: String, required: true },
  kind: { type: String, required: true, enum: ["fill", "forced-close", "reset"] },
  executionId: { type: String },
  workflowId: { type: String },
  nodeId: { type: String },
  asset: { type: String, enum: PAPER_ASSETS },
  side: { type: String, enum: ["long", "short"] },
  quantityAtoms: { type: String },
  fillPriceMicros: { type: String },
  bidMicros: { type: String },
  askMicros: { type: String },
  lastMicros: { type: String },
  capturedAt: { type: Date },
  feeMicros: { type: String, required: true, default: "0" },
  slippageBps: { type: Number, required: true, default: 0 },
  realizedPnlMicros: { type: String, required: true, default: "0" },
  reserveDeltaMicros: { type: String, required: true, default: "0" },
  reason: { type: String },
  balanceAfterMicros: { type: String, required: true },
  result: { type: Schema.Types.Mixed },
}, { timestamps: true });
PaperLedgerSchema.index({ userId: 1, createdAt: -1 });
PaperLedgerSchema.index({ executionId: 1, nodeId: 1 }, { unique: true, partialFilterExpression: { executionId: { $type: "string" }, nodeId: { $type: "string" } } });

const PaperLimitOrderSchema = new Schema({
  requestKey: { type: String },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: "Users" },
  workflowId: { type: String, required: true },
  cycleId: { type: String, required: true },
  asset: { type: String, required: true, enum: PAPER_ASSETS },
  side: { type: String, required: true, enum: ["long", "short"] },
  quantityAtoms: { type: String, required: true },
  limitPriceMicros: { type: String, required: true },
  reduceOnly: { type: Boolean, required: true, default: false },
  reservedMicros: { type: String, required: true, default: "0" },
  status: { type: String, required: true, enum: ["open", "filling", "filled", "cancelled", "rejected"] },
  claimedAt: { type: Date },
  completedAt: { type: Date },
  rejectReason: { type: String },
  result: { type: Schema.Types.Mixed },
}, { timestamps: true });
PaperLimitOrderSchema.index({ userId: 1, requestKey: 1 }, { unique: true, partialFilterExpression: { requestKey: { $type: "string" } } });
PaperLimitOrderSchema.index({ status: 1, createdAt: 1 });
PaperLimitOrderSchema.index({ userId: 1, workflowId: 1, createdAt: -1 });

const PaperPositionStopSchema = new Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: "Users" },
  workflowId: { type: String, required: true }, cycleId: { type: String, required: true },
  asset: { type: String, required: true, enum: PAPER_ASSETS }, side: { type: String, required: true, enum: ["long", "short"] },
  stopPriceMicros: { type: String, required: true }, quantityAtoms: { type: String, required: true },
  status: { type: String, required: true, enum: ["active", "triggering"] }, triggeredAt: { type: Date },
}, { timestamps: true });
PaperPositionStopSchema.index({ userId: 1, asset: 1, side: 1, cycleId: 1 }, { unique: true });
PaperPositionStopSchema.index({ status:  1 });

const PaperCycleArchiveSchema = new Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: "Users" },
  cycleId: { type: String, required: true },
  archivedAt: { type: Date, required: true },
  seedMicros: { type: String, required: true },
  cashMicros: { type: String, required: true },
  realizedPnlMicros: { type: String, required: true },
  feesPaidMicros: { type: String, required: true },
  entriesPaused: { type: Boolean, default: true },
  pauseReason: { type: String },
  reconciliationErrors: { type: [String], default: [] },
  positions: { type: [PositionSchema], default: [] },
}, { timestamps: true });
PaperCycleArchiveSchema.index({ userId: 1, cycleId: 1 }, { unique: true });

const MarketQuoteSchema = new Schema({
  asset: { type: String, required: true, enum: PAPER_ASSETS, unique: true },
  symbol: { type: String, required: true },
  bid: { type: String, required: true },
  ask: { type: String, required: true },
  last: { type: String, required: true },
  capturedAt: { type: Date, required: true },
}, { timestamps: true });

const MarketFeedStatusSchema = new Schema({
  _id: { type: String, default: "kraken-spot" },
  source: { type: String, required: true, default: "Kraken public spot ticker" },
  status: { type: String, required: true, enum: ["connecting", "healthy", "stale", "unavailable"] },
  lastSuccessAt: { type: Date },
  lastErrorAt: { type: Date },
  lastError: { type: String },
}, { timestamps: true });

function model(name: string, schema: Schema) {
  return (mongoose.models[name] as mongoose.Model<any> | undefined) ?? mongoose.model<any>(name, schema);
}
export const PaperAccountModel = model("PaperAccounts", PaperAccountSchema);
export const PaperLedgerModel = model("PaperLedger", PaperLedgerSchema);
export const PaperLimitOrderModel = model("PaperLimitOrders", PaperLimitOrderSchema);
export const PaperPositionStopModel = model("PaperPositionStops", PaperPositionStopSchema);
export const PaperCycleArchiveModel = model("PaperCycleArchives", PaperCycleArchiveSchema);
export const MarketQuoteModel = model("MarketQuotes", MarketQuoteSchema);
export const MarketFeedStatusModel = model("MarketFeedStatus", MarketFeedStatusSchema);

export function decimalToScaled(value: string | number, decimals: number, mode: "nearest" | "up" | "down" = "nearest") {
  const input = String(value).trim().toLowerCase();
  const match = input.match(/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/);
  if (!match) throw new Error("Invalid decimal value");
  const sign = match[1] === "-" ? -1n : 1n;
  const fraction = match[3] ?? "";
  const exponent = Number(match[4] ?? 0);
  const digits = BigInt(`${match[2]}${fraction}` || "0");
  const shift = decimals - fraction.length + exponent;
  if (shift >= 0) return sign * digits * (10n ** BigInt(shift));
  const divisor = 10n ** BigInt(-shift);
  const quotient = digits / divisor;
  const remainder = digits % divisor;
  const increment = mode === "up" ? remainder > 0n : mode === "nearest" ? remainder * 2n >= divisor : false;
  return sign * (quotient + (increment ? 1n : 0n));
}

export function scaledToDecimal(value: bigint | string, decimals: number) {
  const integer = BigInt(value);
  const sign = integer < 0n ? "-" : "";
  const absolute = integer < 0n ? -integer : integer;
  const divisor = 10n ** BigInt(decimals);
  const whole = absolute / divisor;
  const fractional = (absolute % divisor).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${sign}${whole}${fractional ? `.${fractional}` : ""}`;
}

export function divideRounded(numerator: bigint, denominator: bigint, mode: "nearest" | "up" | "down" = "nearest") {
  if (denominator <= 0n) throw new Error("Denominator must be positive");
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  const quotient = absolute / denominator;
  const remainder = absolute % denominator;
  const increment = mode === "up" ? remainder > 0n : mode === "nearest" ? remainder * 2n >= denominator : false;
  return sign * (quotient + (increment ? 1n : 0n));
}

export function notionalMicros(quantityAtoms: bigint, priceMicros: bigint, mode: "nearest" | "up" | "down" = "nearest") {
  return divideRounded(quantityAtoms * priceMicros, QUANTITY_SCALE, mode);
}

export function configuredBps(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 0 || value > 10_000) return fallback;
  return value;
}

export function currentPriceMaxAgeMs() {
  const value = Number(process.env.PRICE_FEED_MAX_AGE_MS ?? DEFAULT_PRICE_MAX_AGE_MS);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 60_000) : DEFAULT_PRICE_MAX_AGE_MS;
}

export function quoteIsFresh(quote: Pick<KrakenQuote, "capturedAt">, now = Date.now()) {
  const age = now - new Date(quote.capturedAt).getTime();
  return age >= 0 && age <= currentPriceMaxAgeMs();
}

export async function ensurePaperAccount(userId: string) {
  const seedUsd = process.env.PAPER_STARTING_BALANCE_USD ?? DEFAULT_STARTING_BALANCE_USD;
  let seedMicros: string;
  try {
    const parsed = decimalToScaled(seedUsd, USD_DECIMALS, "down");
    if (parsed <= 0n) throw new Error("Starting balance must be positive");
    seedMicros = parsed.toString();
  } catch {
    throw new Error("PAPER_STARTING_BALANCE_USD must be a positive USD amount");
  }
  const objectId = new mongoose.Types.ObjectId(userId);
  try {
    const account = await PaperAccountModel.findOneAndUpdate(
      { userId: objectId },
      { $setOnInsert: { userId: objectId, cycleId: crypto.randomUUID(), seedMicros, cashMicros: seedMicros, realizedPnlMicros: "0", feesPaidMicros: "0", pendingOrderReservedMicros: "0", positions: [], version: 0, entriesPaused: true, pauseReason: "Initial account verification required" } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    ).lean();
    if (!account) throw new Error("Could not initialize paper account");
    return account as unknown as PaperAccountRecord;
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const account = await PaperAccountModel.findOne({ userId: objectId }).lean();
    if (!account) throw error;
    return account as unknown as PaperAccountRecord;
  }
}

export type PositionRecord = { asset: PaperAsset; side: PositionSide; quantityAtoms: string; entryNotionalMicros: string; reservedMicros: string };
export type PaperAccountRecord = { entriesPaused?: boolean; pauseReason?: string; reconciliationErrors?: string[]; _id: mongoose.Types.ObjectId; userId: mongoose.Types.ObjectId; cycleId: string; seedMicros: string; cashMicros: string; realizedPnlMicros: string; feesPaidMicros: string; pendingOrderReservedMicros?: string; positions: PositionRecord[]; version: number };

export async function getLatestQuotes() {
  return await MarketQuoteModel.find({ asset: { $in: PAPER_ASSETS } }).lean() as unknown as KrakenQuote[];
}

export async function getCommittedPaperFill(executionId: string, nodeId: string) {
  const existing = await PaperLedgerModel.findOne({ executionId, nodeId, kind: "fill" }).select("result").lean();
  return existing?.result as Record<string, unknown> | undefined;
}

export async function getPaperPortfolio(userId: string) {
  const account = await ensurePaperAccount(userId);
  const [quotes, feed] = await Promise.all([
    getLatestQuotes(),
    MarketFeedStatusModel.findById("kraken-spot").lean(),
  ]);
  const byAsset = new Map(quotes.map((quote) => [quote.asset, quote]));
  const feeBps = configuredBps("PAPER_TAKER_FEE_BPS", DEFAULT_TAKER_FEE_BPS);
  const slippageBps = configuredBps("PAPER_EXTRA_SLIPPAGE_BPS", DEFAULT_EXTRA_SLIPPAGE_BPS);
  let unrealized = 0n;
  let marksFresh = true;
  const positions = account.positions.map((position) => {
    const quantity = BigInt(position.quantityAtoms);
    const basis = BigInt(position.entryNotionalMicros);
    const quote = byAsset.get(position.asset);
    if (!quote || !quoteIsFresh(quote)) {
      marksFresh = false;
      return { ...position, quantity: scaledToDecimal(quantity, QUANTITY_DECIMALS), averageEntryPrice: scaledToDecimal(divideRounded(basis * QUANTITY_SCALE, quantity), USD_DECIMALS), markPrice: null, estimatedClosePrice: null, unrealizedPnl: null, markCapturedAt: quote?.capturedAt ?? null, markStatus: "stale" as const };
    }
    const bidMicros = decimalToScaled(quote.bid, USD_DECIMALS);
    const askMicros = decimalToScaled(quote.ask, USD_DECIMALS);
    const exitReference = position.side === "long" ? bidMicros : askMicros;
    const exitFill = position.side === "long"
      ? divideRounded(exitReference * BigInt(10_000 - slippageBps), 10_000n, "down")
      : divideRounded(exitReference * BigInt(10_000 + slippageBps), 10_000n, "up");
    const closeNotional = notionalMicros(quantity, exitFill, "up");
    const closeFee = divideRounded(closeNotional * BigInt(feeBps), 10_000n, "up");
    const gross = position.side === "long" ? closeNotional - basis : basis - closeNotional;
    const net = gross - closeFee;
    unrealized += net;
    return { ...position, quantity: scaledToDecimal(quantity, QUANTITY_DECIMALS), averageEntryPrice: scaledToDecimal(divideRounded(basis * QUANTITY_SCALE, quantity), USD_DECIMALS), markPrice: scaledToDecimal(exitReference, USD_DECIMALS), estimatedClosePrice: scaledToDecimal(exitFill, USD_DECIMALS), unrealizedPnl: scaledToDecimal(net, USD_DECIMALS), markCapturedAt: quote.capturedAt, markStatus: "fresh" as const };
  });
  const cash = BigInt(account.cashMicros);
  const reserved = account.positions.reduce((sum, position) => sum + BigInt(position.reservedMicros), 0n) + BigInt(account.pendingOrderReservedMicros ?? "0");
  const equity = marksFresh ? cash + unrealized : null;
  const ledger = await PaperLedgerModel.find({ userId: account.userId }).sort({ createdAt: -1, _id: -1 }).limit(100).lean();
  const archivedCycles = await PaperCycleArchiveModel.find({ userId: account.userId }).sort({ archivedAt: -1 }).limit(20).lean();
  const now = Date.now();
  const lastSuccessAt = feed?.lastSuccessAt ? new Date(feed.lastSuccessAt) : null;
  const feedFresh = lastSuccessAt ? now - lastSuccessAt.getTime() <= currentPriceMaxAgeMs() && now >= lastSuccessAt.getTime() : false;
  return {
    account: {
      cycleId: account.cycleId,
      entriesPaused: account.entriesPaused === true,
      pauseReason: account.pauseReason ?? null,
      reconciliationErrors: account.reconciliationErrors ?? [],
      seedBalance: scaledToDecimal(BigInt(account.seedMicros), USD_DECIMALS),
      cash: scaledToDecimal(cash, USD_DECIMALS),
      reservedBuyingPower: scaledToDecimal(reserved, USD_DECIMALS),
      availableBuyingPower: scaledToDecimal(cash - reserved, USD_DECIMALS),
      totalEquity: equity === null ? null : scaledToDecimal(equity, USD_DECIMALS),
      realizedPnl: scaledToDecimal(BigInt(account.realizedPnlMicros), USD_DECIMALS),
      unrealizedPnl: marksFresh ? scaledToDecimal(unrealized, USD_DECIMALS) : null,
      feesPaid: scaledToDecimal(BigInt(account.feesPaidMicros), USD_DECIMALS),
      marksFresh,
    },
    positions,
    ledger,
    archivedCycles: archivedCycles.map((cycle) => ({
      cycleId: cycle.cycleId,
      archivedAt: cycle.archivedAt,
      seedBalance: scaledToDecimal(BigInt(cycle.seedMicros), USD_DECIMALS),
      endingCash: scaledToDecimal(BigInt(cycle.cashMicros), USD_DECIMALS),
      realizedPnl: scaledToDecimal(BigInt(cycle.realizedPnlMicros), USD_DECIMALS),
      feesPaid: scaledToDecimal(BigInt(cycle.feesPaidMicros), USD_DECIMALS),
      openPositions: cycle.positions.length,
    })),
    assumptions: { source: "Kraken public spot ticker", feeBps, extraSlippageBps: slippageBps, maxQuoteAgeMs: currentPriceMaxAgeMs() },
    marketData: {
      source: "Kraken public spot ticker",
      status: feedFresh ? "healthy" : feed?.lastSuccessAt ? "stale" : feed?.status ?? "connecting",
      capturedAt: lastSuccessAt,
      lastError: feed?.lastError ?? null,
      quoteCount: quotes.length,
      maxQuoteAgeMs: currentPriceMaxAgeMs(),
    },
  };
}

export async function resetPaperPortfolio(userId: string) {
  const account = await ensurePaperAccount(userId);
  const seed = BigInt(account.seedMicros);
  const userObjectId = new mongoose.Types.ObjectId(userId);
  const nextCycleId = crypto.randomUUID();
  const session = await mongoose.startSession();
  let response: { cycleId: string; balance: string } | undefined;
  try {
    await session.withTransaction(async () => {
      const current = await PaperAccountModel.findOne({ userId: userObjectId }).session(session).lean() as unknown as PaperAccountRecord | null;
      if (!current) throw new Error("Paper account not found");
      await PaperCycleArchiveModel.create([{
        userId: userObjectId, cycleId: current.cycleId, archivedAt: new Date(), seedMicros: current.seedMicros,
        cashMicros: current.cashMicros, realizedPnlMicros: current.realizedPnlMicros, feesPaidMicros: current.feesPaidMicros, positions: current.positions,
      }], { session });
      await paperEvent(userObjectId, "portfolio", {}, session);
      await PaperLedgerModel.create([{
        eventId: `reset:${current.cycleId}`, userId: userObjectId, cycleId: current.cycleId, kind: "reset", feeMicros: "0", slippageBps: 0,
        realizedPnlMicros: "0", reserveDeltaMicros: "0", balanceAfterMicros: seed.toString(), reason: "User reset paper portfolio",
      }], { session });
      await PaperAccountModel.updateOne({ _id: current._id }, {
        $set: { cycleId: nextCycleId, seedMicros: seed.toString(), cashMicros: seed.toString(), realizedPnlMicros: "0", feesPaidMicros: "0", pendingOrderReservedMicros: "0", positions: [] },
        $inc: { version: 1 },
      }, { session });
      await PaperLimitOrderModel.updateMany({ userId: userObjectId, cycleId: current.cycleId, status: { $in: ["open", "filling"] } }, { $set: { status: "cancelled", completedAt: new Date(), rejectReason: "Paper portfolio reset" } }, { session });
      await PaperPositionStopModel.deleteMany({ userId: userObjectId, cycleId: current.cycleId }, { session });
      response = { cycleId: nextCycleId, balance: scaledToDecimal(seed, USD_DECIMALS) };
    });
  } finally {
    await session.endSession();
  }
  if (!response) throw new Error("Portfolio reset did not complete");
  return response;
}

export async function submitPaperFill(input: {
  userId: string;
  executionId?: string;
  executionAttempt?: number;
  workflowId?: string;
  nodeId: string;
  results?: Array<Record<string, unknown>>;
  asset: PaperAsset;
  side: PositionSide;
  quantity: string | number;
  reduceOnly: boolean;
  guardPrice?: string | number;
  commandKey?: string;
  limitOrderId?: string;
  quote: KrakenQuote;
}) {
  if (input.quote.asset !== input.asset) throw new Error("Quote asset does not match the paper order");
  if (!quoteIsFresh(input.quote)) throw new Error("Kraken quote is stale; no paper fill was recorded");
  const account = await ensurePaperAccount(input.userId);
  const userObjectId = new mongoose.Types.ObjectId(input.userId);
  const quantityAtoms = decimalToScaled(input.quantity, QUANTITY_DECIMALS, "nearest");
  if (quantityAtoms <= 0n) throw new Error("Quantity must be greater than zero");
  const feeBps = configuredBps("PAPER_TAKER_FEE_BPS", DEFAULT_TAKER_FEE_BPS);
  const slippageBps = configuredBps("PAPER_EXTRA_SLIPPAGE_BPS", DEFAULT_EXTRA_SLIPPAGE_BPS);
  const referenceMicros = decimalToScaled(input.side === "long" ? input.quote.ask : input.quote.bid, USD_DECIMALS);
  const fillMicros = input.side === "long"
    ? divideRounded(referenceMicros * BigInt(10_000 + slippageBps), 10_000n, "up")
    : divideRounded(referenceMicros * BigInt(10_000 - slippageBps), 10_000n, "down");
  if (fillMicros <= 0n) throw new Error("Quote produced an invalid simulated fill price");
  if (input.guardPrice !== undefined) {
    const guardMicros = decimalToScaled(input.guardPrice, USD_DECIMALS, "nearest");
    if (guardMicros <= 0n || (input.side === "long" ? fillMicros > guardMicros : fillMicros < guardMicros)) {
      throw new Error(input.side === "long" ? "Estimated LONG fill exceeds its maximum guard price" : "Estimated SHORT fill is below its minimum guard price");
    }
  }
  const orderNotional = notionalMicros(quantityAtoms, fillMicros, "up");
  const feeMicros = divideRounded(orderNotional * BigInt(feeBps), 10_000n, "up");
  const maxQuantity = decimalToScaled(process.env.MAX_ORDER_QUANTITY ?? "10", QUANTITY_DECIMALS, "down");
  const maxNotional = decimalToScaled(process.env.MAX_ORDER_NOTIONAL ?? "1000000", USD_DECIMALS, "down");
  if (quantityAtoms > maxQuantity) throw new Error("Order quantity exceeds MAX_ORDER_QUANTITY");
  if (orderNotional > maxNotional) throw new Error("Order notional exceeds MAX_ORDER_NOTIONAL");
  const eventId = input.commandKey ? `command:${input.userId}:${input.commandKey}` : input.nodeId.startsWith("stop:") ? input.nodeId : input.limitOrderId ? `limit:${input.limitOrderId}` : input.executionId ? `${input.executionId}:${input.nodeId}` : crypto.randomUUID();
  const session = await mongoose.startSession();
  let committedResult: Record<string, unknown> | undefined;
  let updatedResults: Array<Record<string, unknown>> | undefined;
  try {
    await session.withTransaction(async () => {
      if (!quoteIsFresh(input.quote)) throw new Error("Kraken quote became stale before the paper fill");
      const duplicate = await PaperLedgerModel.findOne({ eventId }).session(session).lean();
      if (duplicate) {
        if (duplicate.asset !== input.asset || duplicate.result?.side !== input.side || duplicate.workflowId !== input.workflowId || duplicate.quantityAtoms !== quantityAtoms.toString()) throw new Error('Request ID was already used for a different trade');
        committedResult = duplicate.result as Record<string, unknown>;
        return;
      }
      const current = await PaperAccountModel.findOne({ userId: userObjectId }).session(session).lean() as unknown as PaperAccountRecord | null;
      if (!current) throw new Error("Paper account not found");
      if (!input.reduceOnly && current.entriesPaused) throw new Error(`New entries paused: ${current.pauseReason ?? 'account safety check'}`);
      if (!input.reduceOnly && input.workflowId) {
        const { WorkflowModel } = await import('db/client');
        const workflow = await WorkflowModel.findById(input.workflowId).session(session).lean();
        if (!workflow?.enabled) throw new Error('Workflow is paused; new entry blocked');
        // Serialize entry fills with workflow pause/stop operations.
        await WorkflowModel.updateOne({ _id: workflow._id, enabled: true }, { $set: { lastEntryAt: new Date() } }, { session, strict: false });
      }
      const limitOrder = input.limitOrderId ? await PaperLimitOrderModel.findOne({ _id: input.limitOrderId, userId: userObjectId, cycleId: current.cycleId, status: "filling" }).session(session).lean() : null;
      if (input.limitOrderId && !limitOrder) throw new Error("Limit order was cancelled or its account cycle changed");
      const limitReservation = BigInt(limitOrder?.reservedMicros ?? "0");
      const pendingReservation = BigInt(current.pendingOrderReservedMicros ?? "0");
      if (pendingReservation < limitReservation) throw new Error("Pending order reservation is inconsistent");
      const positions = current.positions.map((position) => ({ ...position }));
      const cash = BigInt(current.cashMicros);
      const reserveTotal = positions.reduce((sum, position) => sum + BigInt(position.reservedMicros), 0n) + pendingReservation - limitReservation;
      let realizedPnl = 0n;
      let reserveDelta = 0n;
      let nextFee = feeMicros;
      const positionSide: PositionSide = input.reduceOnly ? (input.side === "long" ? "short" : "long") : input.side;
      const index = positions.findIndex((position) => position.asset === input.asset && position.side === positionSide);
      const previous = index >= 0 ? positions[index] : undefined;
      if (input.reduceOnly) {
        if (!previous) throw new Error("Reduce-only order has no opposing position to close");
        const oldQty = BigInt(previous.quantityAtoms);
        if (quantityAtoms > oldQty) throw new Error("Reduce-only quantity exceeds the position size");
        const oldBasis = BigInt(previous.entryNotionalMicros);
        const oldReserve = BigInt(previous.reservedMicros);
        const basisPart = quantityAtoms === oldQty ? oldBasis : divideRounded(oldBasis * quantityAtoms, oldQty);
        const reservePart = quantityAtoms === oldQty ? oldReserve : divideRounded(oldReserve * quantityAtoms, oldQty);
        realizedPnl = positionSide === "long" ? orderNotional - basisPart : basisPart - orderNotional;
        reserveDelta = -reservePart;
        positions.splice(index, 1);
        if (quantityAtoms < oldQty) positions.push({
          ...previous,
          quantityAtoms: (oldQty - quantityAtoms).toString(),
          entryNotionalMicros: (oldBasis - basisPart).toString(),
          reservedMicros: (oldReserve - reservePart).toString(),
        });
      } else {
        if (cash - reserveTotal < orderNotional + feeMicros) throw new Error("Insufficient paper buying power for notional and estimated fee");
        reserveDelta = orderNotional;
        if (previous) {
          positions[index] = {
            ...previous,
            quantityAtoms: (BigInt(previous.quantityAtoms) + quantityAtoms).toString(),
            entryNotionalMicros: (BigInt(previous.entryNotionalMicros) + orderNotional).toString(),
            reservedMicros: (BigInt(previous.reservedMicros) + orderNotional).toString(),
          };
        } else {
          positions.push({ asset: input.asset, side: positionSide, quantityAtoms: quantityAtoms.toString(), entryNotionalMicros: orderNotional.toString(), reservedMicros: orderNotional.toString() });
        }
      }
      const cashAfter = cash + realizedPnl - nextFee;
      const feesAfter = BigInt(current.feesPaidMicros) + nextFee;
      const accountUpdate = await PaperAccountModel.updateOne({ _id: current._id, version: current.version }, {
        $set: { cashMicros: cashAfter.toString(), realizedPnlMicros: (BigInt(current.realizedPnlMicros) + realizedPnl).toString(), feesPaidMicros: feesAfter.toString(), pendingOrderReservedMicros: (pendingReservation - limitReservation).toString(), positions },
        $inc: { version: 1 },
      }, { session });
      if (accountUpdate.matchedCount !== 1) throw new Error("Paper account changed concurrently; retry the order");
      for (const side of ["long", "short"] as const) {
        const position = positions.find((item) => item.asset === input.asset && item.side === side);
        const stopFilter = { userId: userObjectId, cycleId: current.cycleId, asset: input.asset, side, status: "active" };
        if (position) await PaperPositionStopModel.updateOne(stopFilter, { $set: { quantityAtoms: position.quantityAtoms } }, { session });
        else await PaperPositionStopModel.deleteOne(stopFilter, { session });
      }
      const result = {
        mode: "paper",
        source: "Kraken public spot ticker",
        asset: input.asset,
        side: input.side,
        effect: input.reduceOnly ? "reduce-only" : "open-or-add",
        quantity: scaledToDecimal(quantityAtoms, QUANTITY_DECIMALS),
        referencePrice: scaledToDecimal(referenceMicros, USD_DECIMALS),
        fillPrice: scaledToDecimal(fillMicros, USD_DECIMALS),
        bid: input.quote.bid,
        ask: input.quote.ask,
        last: input.quote.last,
        capturedAt: new Date(input.quote.capturedAt).toISOString(),
        feeEstimate: scaledToDecimal(nextFee, USD_DECIMALS),
        feeBps,
        extraSlippageBps: slippageBps,
        realizedPnl: scaledToDecimal(realizedPnl, USD_DECIMALS),
        cashAfter: scaledToDecimal(cashAfter, USD_DECIMALS),
        availableBuyingPowerAfter: scaledToDecimal(cashAfter - reserveTotal - reserveDelta, USD_DECIMALS),
      };
      await paperEvent(userObjectId, "portfolio", {}, session);
      await PaperLedgerModel.create([{
        eventId, userId: userObjectId, cycleId: current.cycleId, kind: "fill", executionId: input.executionId, workflowId: input.workflowId, nodeId: input.nodeId,
        asset: input.asset, side: positionSide, quantityAtoms: quantityAtoms.toString(), fillPriceMicros: fillMicros.toString(),
        bidMicros: decimalToScaled(input.quote.bid, USD_DECIMALS).toString(), askMicros: decimalToScaled(input.quote.ask, USD_DECIMALS).toString(),
        lastMicros: decimalToScaled(input.quote.last, USD_DECIMALS).toString(), capturedAt: input.quote.capturedAt,
        feeMicros: nextFee.toString(), slippageBps, realizedPnlMicros: realizedPnl.toString(), reserveDeltaMicros: reserveDelta.toString(), balanceAfterMicros: cashAfter.toString(), result,
      }], { session });
      committedResult = result;
      if (limitOrder) {
        const orderUpdate = await PaperLimitOrderModel.updateOne({ _id: limitOrder._id, status: "filling" }, { $set: { status: "filled", completedAt: new Date(), result } }, { session });
        if (orderUpdate.matchedCount !== 1) throw new Error("Limit order status changed during fill");
      }
      if (input.executionId) {
        const execution = await ExecutionModel.findOne({ _id: input.executionId, status: "running", ...(input.executionAttempt === undefined ? {} : { attempt: input.executionAttempt }) }).session(session).lean();
        if (!execution) throw new Error("Execution is no longer active");
        const currentResults = Array.isArray(execution.results) ? execution.results as Array<Record<string, unknown>> : [];
        const successAction = { nodeId: input.nodeId, status: "success", result };
        const existingIndex = currentResults.findIndex((entry) => entry.nodeId === input.nodeId);
        updatedResults = existingIndex >= 0 ? currentResults.map((entry, i) => i === existingIndex ? successAction : entry) : [...currentResults, successAction];
        await ExecutionModel.updateOne({ _id: input.executionId, status: "running", ...(input.executionAttempt === undefined ? {} : { attempt: input.executionAttempt }) }, { $set: { results: updatedResults } }, { session });
      }
    });
  } finally {
    await session.endSession();
  }
  if (!committedResult) throw new Error("Paper fill transaction did not produce a result");
  return { result: committedResult, results: updatedResults };
}

export async function forceCloseShortsAtRiskLimit(quote: KrakenQuote) {
  const shortAccounts = await PaperAccountModel.find({ positions: { $elemMatch: { asset: quote.asset, side: "short" } } }).lean() as unknown as PaperAccountRecord[];
  const feeBps = configuredBps("PAPER_TAKER_FEE_BPS", DEFAULT_TAKER_FEE_BPS);
  const slippageBps = configuredBps("PAPER_EXTRA_SLIPPAGE_BPS", DEFAULT_EXTRA_SLIPPAGE_BPS);
  const askMicros = decimalToScaled(quote.ask, USD_DECIMALS);
  const marketCloseMicros = divideRounded(askMicros * BigInt(10_000 + slippageBps), 10_000n, "up");
  for (const account of shortAccounts) {
    const shortPositions = account.positions.filter((position) => position.asset === quote.asset && position.side === "short");
    for (const position of shortPositions) {
      const quantity = BigInt(position.quantityAtoms);
      const basis = BigInt(position.entryNotionalMicros);
      const reserve = BigInt(position.reservedMicros);
      const currentNotional = notionalMicros(quantity, marketCloseMicros, "up");
      const currentFee = divideRounded(currentNotional * BigInt(feeBps), 10_000n, "up");
      if (currentNotional - basis + currentFee <= reserve) continue;
      const targetNotional = divideRounded((basis + reserve) * 10_000n, BigInt(10_000 + feeBps), "down");
      const targetPrice = divideRounded(targetNotional * QUANTITY_SCALE, quantity, "up");
      const closeNotional = notionalMicros(quantity, targetPrice, "up");
      const closeFee = divideRounded(closeNotional * BigInt(feeBps), 10_000n, "up");
      const realized = basis - closeNotional;
      const eventId = `forced-close:${account.cycleId}:${quote.asset}:${quote.capturedAt.getTime()}:${position.quantityAtoms}:${position.entryNotionalMicros}`;
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const current = await PaperAccountModel.findOne({ _id: account._id, version: account.version }).session(session).lean() as unknown as PaperAccountRecord | null;
          if (!current) return;
          if (await PaperLedgerModel.exists({ eventId }).session(session)) return;
          const rest = current.positions.filter((item) => !(item.asset === quote.asset && item.side === "short" && item.quantityAtoms === position.quantityAtoms && item.entryNotionalMicros === position.entryNotionalMicros));
          const cashAfter = BigInt(current.cashMicros) + realized - closeFee;
          const update = await PaperAccountModel.updateOne({ _id: current._id, version: current.version }, {
            $set: { cashMicros: cashAfter.toString(), realizedPnlMicros: (BigInt(current.realizedPnlMicros) + realized).toString(), feesPaidMicros: (BigInt(current.feesPaidMicros) + closeFee).toString(), positions: rest },
            $inc: { version: 1 },
          }, { session });
          if (update.matchedCount !== 1) throw new Error("Paper account changed concurrently; retry forced close");
          await paperEvent(current.userId, "portfolio", {}, session);
          await PaperLedgerModel.create([{
            eventId, userId: current.userId, cycleId: current.cycleId, kind: "forced-close", asset: quote.asset, side: "short", quantityAtoms: position.quantityAtoms,
            fillPriceMicros: targetPrice.toString(), bidMicros: decimalToScaled(quote.bid, USD_DECIMALS).toString(), askMicros: askMicros.toString(), lastMicros: decimalToScaled(quote.last, USD_DECIMALS).toString(),
            capturedAt: quote.capturedAt, feeMicros: closeFee.toString(), slippageBps, realizedPnlMicros: realized.toString(), reserveDeltaMicros: (-reserve).toString(), balanceAfterMicros: cashAfter.toString(),
            reason: "Short loss reached the position's reserved loss limit", result: { mode: "paper", type: "forced-close", asset: quote.asset, side: "short", fillPrice: scaledToDecimal(targetPrice, USD_DECIMALS), capturedAt: quote.capturedAt.toISOString(), feeEstimate: scaledToDecimal(closeFee, USD_DECIMALS), realizedPnl: scaledToDecimal(realized, USD_DECIMALS) },
          }], { session });
        });
      } finally {
        await session.endSession();
      }
    }
  }
}
