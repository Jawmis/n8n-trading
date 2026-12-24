import mongoose from "mongoose";
import { WorkflowModel } from "db/client";
import {
  MarketQuoteModel, PaperAccountModel, PaperPositionStopModel,
  PAPER_ASSETS, QUANTITY_DECIMALS, USD_DECIMALS, decimalToScaled, ensurePaperAccount,
  getLatestQuotes, quoteIsFresh, scaledToDecimal, submitPaperFill, type KrakenQuote, type PaperAccountRecord, type PaperAsset, type PositionSide,
} from "./paper-portfolio";
import { cancelOpenWorkflowLimitOrders } from "./paper-limit-orders";

function view(stop: Record<string, any>) {
  return { id: String(stop._id), workflowId: stop.workflowId, asset: stop.asset, side: stop.side, stopPrice: scaledToDecimal(stop.stopPriceMicros, USD_DECIMALS), quantity: scaledToDecimal(stop.quantityAtoms, QUANTITY_DECIMALS), status: stop.status, triggeredAt: stop.triggeredAt ?? null };
}

export async function listPaperPositionStops(userId: string, asset: PaperAsset) {
  const rows = await PaperPositionStopModel.find({ userId: new mongoose.Types.ObjectId(userId), asset }).lean();
  return rows.map(view);
}

export async function setPaperPositionStop(input: { userId: string; workflowId: string; asset: PaperAsset; side: PositionSide; stopPrice: string }) {
  if (!PAPER_ASSETS.includes(input.asset) || !/^\d+(?:\.\d{1,6})?$/.test(input.stopPrice)) throw new Error("Invalid stop price");
  const stopPriceMicros = decimalToScaled(input.stopPrice, USD_DECIMALS);
  if (stopPriceMicros <= 0n) throw new Error("Stop price must be positive");
  const quote = await MarketQuoteModel.findOne({ asset: input.asset }).lean() as unknown as KrakenQuote | null;
  if (!quote || !quoteIsFresh(quote)) throw new Error("A fresh quote is required to set a position stop");
  const executable = decimalToScaled(input.side === "long" ? quote.bid : quote.ask, USD_DECIMALS);
  if (input.side === "long" ? stopPriceMicros >= executable : stopPriceMicros <= executable) throw new Error(input.side === "long" ? "A long stop must be below the current bid" : "A short stop must be above the current ask");
  const account = await ensurePaperAccount(input.userId);
  const position = account.positions.find((item) => item.asset === input.asset && item.side === input.side);
  if (!position) throw new Error("No matching open position");
  const stop = await PaperPositionStopModel.findOneAndUpdate(
    { userId: account.userId, asset: input.asset, side: input.side, cycleId: account.cycleId },
    { $set: { workflowId: input.workflowId, quantityAtoms: position.quantityAtoms, stopPriceMicros: stopPriceMicros.toString(), status: "active", triggeredAt: null } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );
  if (!stop) throw new Error("Could not save position stop");
  return view(stop.toObject());
}

export async function deletePaperPositionStop(userId: string, asset: PaperAsset, side: PositionSide) {
  const stop = await PaperPositionStopModel.findOneAndDelete({ userId: new mongoose.Types.ObjectId(userId), asset, side, status: "active" });
  if (!stop) throw new Error("No active stop was found");
}

export async function processPaperPositionStops() {
  await PaperPositionStopModel.updateMany({ status: 'triggering', triggeredAt: { $lt: new Date(Date.now() - 30000) } }, { $set: { status: 'active' } });
  const active = await PaperPositionStopModel.find({ status: "active" }).lean();
  if (!active.length) return;
  const quotes = new Map((await getLatestQuotes()).map((quote) => [quote.asset, quote]));
  for (const stop of active) {
    const quote = quotes.get(stop.asset as PaperAsset);
    if (!quote || !quoteIsFresh(quote)) continue;
    const executable = decimalToScaled(stop.side === "long" ? quote.bid : quote.ask, USD_DECIMALS);
    const level = BigInt(stop.stopPriceMicros);
    if (stop.side === "long" ? executable > level : executable < level) continue;
    const claim = await PaperPositionStopModel.findOneAndUpdate({ _id: stop._id, status: "active" }, { $set: { status: "triggering", triggeredAt: new Date() } }, { returnDocument: "after" });
    if (!claim) continue;
    try {
      await WorkflowModel.updateOne({ _id: stop.workflowId }, { $set: { enabled: false } });
      await cancelOpenWorkflowLimitOrders(String(stop.userId), stop.workflowId);
      const account = await PaperAccountModel.findOne({ userId: stop.userId, cycleId: stop.cycleId }).lean() as unknown as PaperAccountRecord | null;
      const position = account?.positions.find((item) => item.asset === stop.asset && item.side === stop.side);
      if (position) await submitPaperFill({ userId: String(stop.userId), workflowId: stop.workflowId, nodeId: `stop:${stop._id}`, asset: stop.asset as PaperAsset, side: stop.side === "long" ? "short" : "long", quantity: scaledToDecimal(position.quantityAtoms, QUANTITY_DECIMALS), reduceOnly: true, quote });
      await PaperPositionStopModel.deleteOne({ _id: stop._id, status: "triggering" });
      await WorkflowModel.updateOne({ _id: stop.workflowId, enabled: true }, { $set: { enabled: false } });
      await cancelOpenWorkflowLimitOrders(String(stop.userId), stop.workflowId);
    } catch (error) {
      await PaperPositionStopModel.updateOne({ _id: stop._id, status: "triggering" }, { $set: { status: "active" }, $unset: { triggeredAt: 1 } });
      console.error("[executor] position stop processing failed", error);
    }
  }
}
