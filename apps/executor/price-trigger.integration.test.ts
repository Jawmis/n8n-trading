import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ExecutionModel, WorkflowModel } from "db/client";
import { pollOnce } from "./index";

const workflow = {
  _id: "workflow-price-test",
  enabled: true,
  priceState: {} as Record<string, number>,
  nodes: [{ id: "trigger", type: "price-trigger", data: { kind: "TRIGGER", metadata: { asset: "BTC", price: 100, direction: "ABOVE" } } }],
  edges: [],
  published: undefined as unknown,
};

const originals = {
  workflowFind: WorkflowModel.find,
  workflowUpdateOne: WorkflowModel.updateOne,
  executionCreate: ExecutionModel.create,
  executionUpdateMany: ExecutionModel.updateMany,
  executionUpdateOne: ExecutionModel.updateOne,
  workflowFindById: WorkflowModel.findById,
  executionFindOneAndUpdate: ExecutionModel.findOneAndUpdate,
};

beforeEach(() => {
  workflow.priceState = {};
  workflow.published = { _id: workflow._id, revision: 0, nodes: workflow.nodes, edges: workflow.edges };
  process.env.PRICE_FEED_MAX_AGE_MS = "30000";
});

afterEach(() => {
  WorkflowModel.find = originals.workflowFind;
  WorkflowModel.updateOne = originals.workflowUpdateOne;
  ExecutionModel.create = originals.executionCreate;
  ExecutionModel.updateMany = originals.executionUpdateMany;
  ExecutionModel.updateOne = originals.executionUpdateOne;
  WorkflowModel.findById = originals.workflowFindById;
  ExecutionModel.findOneAndUpdate = originals.executionFindOneAndUpdate;
  delete (globalThis as typeof globalThis & { PRICE_FEED?: unknown }).PRICE_FEED;
});

describe("price trigger executor integration", () => {
  test("persists the seed quote and enqueues only on a later crossing", async () => {
    const enqueued: Record<string, unknown>[] = [];
    let quote = 99;
    let writes = 0;
    WorkflowModel.find = (async () => [{ _id: workflow._id, published: workflow.published, priceState: workflow.priceState }]) as unknown as typeof WorkflowModel.find;
    WorkflowModel.updateOne = (async (_filter, update) => {
      writes++;
      const path = "priceState.trigger";
      workflow.priceState.trigger = (update as { $set: Record<string, number> }).$set[path]!;
      return { acknowledged: true, modifiedCount: 1 };
    }) as typeof WorkflowModel.updateOne;
    ExecutionModel.create = (async (job) => { enqueued.push(job as Record<string, unknown>); return job; }) as typeof ExecutionModel.create;
    ExecutionModel.updateMany = (async () => ({ acknowledged: true, modifiedCount: 0 })) as unknown as typeof ExecutionModel.updateMany;
    ExecutionModel.findOneAndUpdate = (async () => null) as unknown as typeof ExecutionModel.findOneAndUpdate;
    (globalThis as typeof globalThis & { PRICE_FEED?: unknown }).PRICE_FEED = { getPrice: async () => ({ price: quote, timestamp: 100_000 }) };

    await pollOnce(100_000, { stops: async () => {}, orders: async () => {} });
    expect(workflow.priceState.trigger).toBe(99);
    await pollOnce(100_001, { stops: async () => {}, orders: async () => {} });
    expect(writes).toBe(1);
    expect(enqueued).toHaveLength(0);
    quote = 101;
    await pollOnce(100_001, { stops: async () => {}, orders: async () => {} });
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.kind).toBe("price");
    expect(String(enqueued[0]?.queueKey)).toContain("workflow-price-test:trigger:");
  });
});

test("sweeps expired jobs once across multiple claims and repeats on the next poll", async () => {
  const sweeps: unknown[] = [];
  let claims = 0;
  ExecutionModel.updateMany = (async (filter: unknown) => {
    sweeps.push(filter);
  }) as unknown as typeof ExecutionModel.updateMany;
  ExecutionModel.findOneAndUpdate = (async () => {
    claims++;
    return claims <= 2 ? { _id: claims, workflowId: "deleted" } : null;
  }) as unknown as typeof ExecutionModel.findOneAndUpdate;
  WorkflowModel.findById = (async () => null) as unknown as typeof WorkflowModel.findById;
  ExecutionModel.updateOne = (async () => ({})) as unknown as typeof ExecutionModel.updateOne;
  const skip = async () => {};
  const stages = { stops: skip, orders: skip, schedule: skip };
  expect(await pollOnce(100_000, stages)).toBe(2);
  expect(claims).toBe(3);
  expect(sweeps).toHaveLength(3);
  await pollOnce(102_000, stages);
  expect(sweeps).toHaveLength(6);
});

test('protection runs before entry stages and a protection failure blocks new exposure', async () => {
  const calls: string[] = [];
  const started = await pollOnce(Date.now(), {
    stops: async () => { calls.push('stops'); throw new Error('Protection unavailable'); },
    orders: async () => { calls.push('orders'); },
    schedule: async () => { calls.push('timers'); },
  });
  expect(started).toBe(0);
  expect(calls).toEqual(['stops']);
});
