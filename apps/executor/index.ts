import { PaperAccountModel, PaperLedgerModel, MarketQuoteModel, MarketFeedStatusModel } from '../shared/paper-portfolio';
import { PaperEventModel } from '../shared/reliability-models';
import { reconcileAccount } from '../shared/paper-recovery';
import mongoose from "mongoose";
import { ExecutionModel, RequestLimitModel, RuntimeControlModel, WorkflowModel } from "db/client";
import { executeWorkflow, type WorkflowLike } from "./execute";
import { crossedThreshold, freshPrice, type PriceDirection, type PriceQuote } from "./price";
import { SUPPORTED_ASSETS } from "common/types";
import { KrakenSpotFeed } from "../shared/kraken-feed";
import { currentPriceMaxAgeMs, PaperLimitOrderModel } from "../shared/paper-portfolio";
import { fillEligiblePaperLimitOrders } from "../shared/paper-limit-orders";
import { PaperPositionStopModel } from "../shared/paper-portfolio";
import { processPaperPositionStops } from "../shared/paper-position-stops";

export const POLL_INTERVAL_MS = 2_000;
export const MAX_JOB_ATTEMPTS = 3;
const JOB_LEASE_MS = 60_000;
const PRICE_EVENT_BUCKET_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let stopping = false;
let healthServer: ReturnType<typeof Bun.serve> | undefined;
let pollCount = 0;
let lastProgressAt = Date.now();
let stageErrors: Record<string, string> = {};
let jobsStarted = 0;
let priceTriggersCrossed = 0;
let priceTriggerJobsEnqueued = 0;
const activeJobs = new Set<Promise<unknown>>();

function startHealthServer() {
  const port = Number(process.env.EXECUTOR_HEALTH_PORT ?? 3001);
  healthServer = Bun.serve({
    port,
    hostname: process.env.EXECUTOR_HEALTH_HOST ?? "0.0.0.0",
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/healthz") return Response.json({ status: "ok" });
      if (path === "/readyz") return Response.json({ status: mongoose.connection.readyState === 1 && Date.now() - lastProgressAt < 30000 ? "ready" : "not_ready", lastProgressAt, stageErrors }, { status: mongoose.connection.readyState === 1 && Date.now() - lastProgressAt < 30000 ? 200 : 503 });
      if (path === "/metrics") return new Response([
        "# TYPE executor_polls_total counter",
        `executor_polls_total ${pollCount}`,
        "# TYPE executor_jobs_started_total counter",
        `executor_jobs_started_total ${jobsStarted}`,
        "# TYPE executor_price_triggers_crossed_total counter",
        `executor_price_triggers_crossed_total ${priceTriggersCrossed}`,
        "# TYPE executor_price_trigger_jobs_enqueued_total counter",
        `executor_price_trigger_jobs_enqueued_total ${priceTriggerJobsEnqueued}`,
        "",
      ].join("\n"), { headers: { "content-type": "text/plain; version=0.0.4" } });
      return new Response("Not found", { status: 404 });
    },
  });
}

function isTimerTrigger(node: WorkflowLike["nodes"][number]) {
  return String(node.data?.kind).toLowerCase() === "trigger" && node.type === "timer";
}

type PriceFeed = { getPrice(asset: string): Promise<PriceQuote> };
function priceFeed() {
  return (globalThis as typeof globalThis & { PRICE_FEED?: PriceFeed }).PRICE_FEED;
}
export function timerIsDue(lastExecution: { startTime?: Date | string } | null, seconds: unknown, now = Date.now()) {
  const interval = Number(seconds);
  if (!Number.isFinite(interval) || interval <= 0) return false;
  if (!lastExecution?.startTime) return true;
  return now - new Date(lastExecution.startTime).getTime() >= interval * 1_000;
}

async function enqueueTimerJobs(now: number) {
  const workflows = await WorkflowModel.find(
    { enabled: true, published: { $ne: null } },
    { published: 1, priceState: 1 },
    { lean: true },
  );
  for (const stored of workflows as unknown as WorkflowLike[]) {
    if (!stored.published) continue;
    const workflow = { ...stored.published, _id: stored._id, priceState: stored.priceState };
    const trigger = workflow.nodes.find((node) => String(node.data?.kind).toLowerCase() === "trigger");
    if (!trigger) continue;
    if (trigger.type === "price-trigger") {
      const feed = priceFeed();
      const metadata = trigger.data?.metadata ?? {};
      const key = `${workflow._id}:${trigger.id}`;
      if (!feed || typeof metadata.asset !== "string" || !SUPPORTED_ASSETS.includes(metadata.asset) || typeof metadata.price !== "number") {
        if (workflow.priceState?.[trigger.id] !== undefined) {
          await WorkflowModel.updateOne({ _id: workflow._id }, { $unset: { [`priceState.${trigger.id}`]: 1 } });
        }
        continue;
      }
      try {
        const quote = freshPrice(await feed.getPrice(metadata.asset), now, currentPriceMaxAgeMs());
        const previous = workflow.priceState?.[trigger.id];
        if (!quote) {
          if (previous === undefined) continue;
          await WorkflowModel.updateOne({ _id: workflow._id }, { $unset: { [`priceState.${trigger.id}`]: 1 } });
          continue;
        }
        const current = quote.price;
        if (previous === current) continue;
        await WorkflowModel.updateOne({ _id: workflow._id }, { $set: { [`priceState.${trigger.id}`]: current } });
        if (previous === undefined || !crossedThreshold(previous, current, metadata.price, metadata.direction as PriceDirection | undefined)) continue;
        priceTriggersCrossed += 1;
        await ExecutionModel.create({ workflowId: workflow._id, kind: "price", status: "pending", activeKey: String(workflow._id), snapshot: stored.published, workflowRevision: stored.published.revision, queueKey: `${key}:${Math.floor(quote.timestamp / PRICE_EVENT_BUCKET_MS)}` });
        priceTriggerJobsEnqueued += 1;
      } catch (error) {
        await WorkflowModel.updateOne({ _id: workflow._id }, { $unset: { [`priceState.${trigger.id}`]: 1 } }).catch(() => undefined);
        if ((error as { code?: number })?.code !== 11000) console.error("[executor] price trigger enqueue failed", error);
      }
      continue;
    }
    if (!isTimerTrigger(trigger)) continue;
    const seconds = Number(trigger.data?.metadata?.time);
    const maxRuns = Number(trigger.data?.metadata?.maxRuns);
    if (Number.isInteger(maxRuns) && maxRuns > 0) {
      const completedRuns = await ExecutionModel.countDocuments({ workflowId: workflow._id, workflowRevision: workflow.revision, status: "success" });
      if (completedRuns >= maxRuns) {
        await WorkflowModel.updateOne({ _id: workflow._id, enabled: true, revision: workflow.revision }, { $set: { enabled: false } });
        continue;
      }
    }
    const lastExecution = await ExecutionModel.findOne({ workflowId: workflow._id })
      .sort({ startTime: -1 }).select("startTime").lean();
    if (!timerIsDue(lastExecution, seconds, now)) continue;
    const slot = Math.floor(now / (seconds * 1_000));
    try {
      await ExecutionModel.create({
        workflowId: workflow._id,
        kind: "timer",
        status: "pending",
        activeKey: String(workflow._id),
        snapshot: stored.published,
        workflowRevision: stored.published.revision,
        queueKey: `${workflow._id}:timer:${slot}`,
      });
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
    }
  }
}

async function recoverExpiredJobs(now: number) {
  const expiredLease = { status: "running" as const, leaseUntil: { $lte: new Date(now) } };
  const uncertainStatuses = ["submitting", "uncertain"] as const;
  await ExecutionModel.updateMany(
    { ...expiredLease, results: { $elemMatch: { status: { $in: uncertainStatuses } } } },
    {
      $set: {
        status: "failure",
        endTime: new Date(now),
        error: "Worker lease expired with an uncertain broker order. Reconcile before another run.",
        "results.$[order].status": "uncertain",
        "results.$[order].error": "Broker outcome is uncertain. Reconcile this order before retrying.",
      },
      $unset: { leaseUntil: 1 },
    },
    { arrayFilters: [{ "order.status": "submitting" }] },
  );
  await ExecutionModel.updateMany(
    { ...expiredLease, results: { $not: { $elemMatch: { status: { $in: uncertainStatuses } } } } },
    {
      $set: {
        status: "failure",
        endTime: new Date(now),
        error: "Worker lease expired before an uncertain broker submission.",
        leaseUntil: null,
      },
      $unset: { queueKey: 1, activeKey: 1 },
    },
  );
  await ExecutionModel.updateMany({ status: 'pending', 'snapshot.nodes': { $elemMatch: { type: 'lighter', 'data.metadata.reduceOnly': { $ne: true } } }, startTime: { $lt: new Date(now - 10000) } }, { $set: { status: 'cancelled', endTime: new Date(now), error: 'Queued market entry expired after 10 seconds' }, $unset: { activeKey: 1, queueKey: 1 } });
}

async function claimAndStartJob(now: number): Promise<boolean> {
  const job = await ExecutionModel.findOneAndUpdate(
    {
      $or: [
        { status: "pending", $or: [{ attempt: { $lt: MAX_JOB_ATTEMPTS } }, { attempt: { $exists: false } }] },
      ],
    },
    {
      $set: { status: "running", claimedAt: new Date(now), leaseUntil: new Date(now + JOB_LEASE_MS) },
      $inc: { attempt: 1 },
    },
    { returnDocument: "after", sort: { startTime: 1 } },
  );
  if (!job) return false;
  const workflow = await WorkflowModel.findById(job.workflowId);
  if (!workflow || !workflow.enabled || !job.snapshot) {
    await ExecutionModel.updateOne({ _id: job._id }, { $set: { status: "failure", endTime: new Date(now), error: "Workflow disabled, deleted, or missing a published execution version", leaseUntil: null }, $unset: { queueKey: 1, activeKey: 1 } });
    return true;
  }
  const task = executeWorkflow(job.snapshot as WorkflowLike, job._id).catch(() => console.error(`[executor] job ${job._id} failed`));
  activeJobs.add(task);
  void task.finally(() => activeJobs.delete(task));
  return true;
}

export type PollStages = { stops?: () => Promise<void>; orders?: () => Promise<void>; schedule?: (now: number) => Promise<void> };
export async function pollOnce(now = Date.now(), stages: PollStages = {}): Promise<number> {
  pollCount += 1;
  stageErrors = {};
  // A protection failure blocks new exposure for this pass. It cannot be hidden by a timer failure.
  try { await (stages.stops ?? processPaperPositionStops)(); }
  catch (error) { stageErrors.stops = String(error); lastProgressAt = Date.now(); return 0; }
  try { await (stages.orders ?? fillEligiblePaperLimitOrders)(); } catch (error) { stageErrors.orders = String(error); }
  try { await (stages.schedule ?? enqueueTimerJobs)(now); } catch (error) { stageErrors.timers = String(error); }
  let started = 0;
  if (!stopping) await recoverExpiredJobs(now);
  while (!stopping && activeJobs.size < 10 && await claimAndStartJob(now)) started += 1;
  lastProgressAt = Date.now();
  jobsStarted += started;
  return started;
}

export async function startPolling() {
  const mongoUrl = process.env.MONGO_URL;
  if (!mongoUrl) throw new Error("MONGO_URL is required");
  if (process.env.TRADING_MODE === "live" || process.env.LIVE_TRADING_ENABLED === "true") throw new Error("Live trading is disabled in this local paper release");
  await mongoose.connect(mongoUrl);
  await Promise.all([RequestLimitModel.init(), RuntimeControlModel.init(), PaperLimitOrderModel.init(), PaperPositionStopModel.init()]);
  const marketFeed = new KrakenSpotFeed();
  const globals = globalThis as typeof globalThis & { PRICE_FEED?: PriceFeed; PAPER_PRICE_FEED?: KrakenSpotFeed };
  globals.PRICE_FEED = marketFeed;
  globals.PAPER_PRICE_FEED = marketFeed;
  await Promise.all([PaperAccountModel.init(), PaperLedgerModel.init(), PaperEventModel.init(), MarketQuoteModel.init(), MarketFeedStatusModel.init()]);
  for (const account of await PaperAccountModel.find().lean()) {
    const wasPaused = account.entriesPaused === true;
    await PaperAccountModel.updateOne({ _id: account._id }, { $set: { entriesPaused: true, pauseReason: account.pauseReason || 'Startup reconciliation' }, $inc: { version: 1 } });
    await reconcileAccount(String(account.userId), !wasPaused);
  }
  // A new worker seeds crossings from the first fresh quote, never from a pre-outage baseline.
  await WorkflowModel.updateMany({}, { $set: { priceState: {} } });
  await marketFeed.start();
  console.log("[executor] connected to MongoDB");
  startHealthServer();
  const stop = () => { stopping = true; };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  while (!stopping) {
    try { await pollOnce(); } catch (error) { console.error("[executor] polling error", error); }
    if (!stopping) await sleep(POLL_INTERVAL_MS);
  }
  healthServer?.stop();
  marketFeed.stop();
  await Promise.allSettled([...activeJobs]);
  await mongoose.disconnect();
}

if (import.meta.main) void startPolling().catch((error) => {
  console.error("[executor] unable to start", error);
  process.exitCode = 1;
});
