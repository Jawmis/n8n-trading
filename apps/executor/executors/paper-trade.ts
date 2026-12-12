import type { WorkflowNodeLike, ActionResult } from "../execute";
import { RuntimeControlModel } from "db/client";
import { getCommittedPaperFill, submitPaperFill, quoteIsFresh, type KrakenQuote, type PaperAsset, type PositionSide } from "../../shared/paper-portfolio";

type PaperFeed = { getQuote(asset: string): Promise<KrakenQuote> };
export type PaperExecutionContext = {
  executionId?: string;
  executionAttempt?: number;
  workflowId?: string;
  userId?: string;
  results?: ActionResult[];
};

export async function executePaperTrade(node: WorkflowNodeLike, beforeSubmit: () => Promise<void> = async () => {}, context: PaperExecutionContext = {}) {
  if (!context.userId) throw new Error("Paper account owner is missing");
  if (process.env.TRADING_MODE === "live" || process.env.LIVE_TRADING_ENABLED === "true") throw new Error("Live trading is disabled in this local paper release");
  if (context.executionId) {
    const existing = await getCommittedPaperFill(context.executionId, node.id);
    if (existing) return { __paperTransactionCommitted: true, result: existing };
  }
  if (process.env.TRADING_KILL_SWITCH === "true") throw new Error("Trading kill switch is enabled");
  const runtimeControl = await RuntimeControlModel.findById("trading").select("killSwitch").lean();
  if (runtimeControl?.killSwitch === true) throw new Error("Trading kill switch is enabled");
  const metadata = node.data?.metadata ?? {};
  const asset = String(metadata.symbol ?? metadata.asset ?? "").toUpperCase();
  if (!["BTC", "ETH", "SOL"].includes(asset)) throw new Error(`Unsupported paper asset: ${asset || "missing"}`);
  const side = String(metadata.type ?? metadata.side ?? "").toLowerCase();
  if (side !== "long" && side !== "short") throw new Error("Paper trade side must be LONG or SHORT");
  const quantity = metadata.qty ?? metadata.quantity;
  if (typeof quantity !== "number" && typeof quantity !== "string") throw new Error("Paper trade quantity is required");
  const leverage = metadata.leverage;
  if (leverage !== undefined && Number(leverage) !== 1) throw new Error("Paper trading is unleveraged; remove leverage values above 1");
  const guardPrice = metadata.price;
  if (guardPrice !== undefined && (typeof guardPrice !== "number" || !Number.isFinite(guardPrice) || guardPrice <= 0)) throw new Error("Guard price must be greater than zero");
  const feed = (globalThis as typeof globalThis & { PAPER_PRICE_FEED?: PaperFeed }).PAPER_PRICE_FEED;
  if (!feed) throw new Error("Kraken paper price feed is unavailable");
  const quote = await feed.getQuote(asset);
  if (!quoteIsFresh(quote)) throw new Error(`Kraken quote for ${asset} is stale; no paper fill was recorded`);
  await beforeSubmit();
  const latestQuote = await feed.getQuote(asset);
  if (!quoteIsFresh(latestQuote)) throw new Error(`Kraken quote for ${asset} is stale; no paper fill was recorded`);
  if (process.env.TRADING_KILL_SWITCH === "true" || (await RuntimeControlModel.findById("trading").select("killSwitch").lean())?.killSwitch === true) {
    throw new Error("Trading kill switch is enabled");
  }
  const committed = await submitPaperFill({
    userId: context.userId,
    executionId: context.executionId,
    executionAttempt: context.executionAttempt,
    workflowId: context.workflowId,
    nodeId: node.id,
    results: context.results as unknown as Array<Record<string, unknown>> | undefined,
    asset: asset as PaperAsset,
    side: side as PositionSide,
    quantity,
    reduceOnly: metadata.reduceOnly === true,
    guardPrice: guardPrice as number | undefined,
    quote: latestQuote,
  });
  return { __paperTransactionCommitted: true, result: committed.result, results: committed.results };
}
