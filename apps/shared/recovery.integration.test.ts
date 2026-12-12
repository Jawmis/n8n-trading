import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import mongoose from 'mongoose';
import { WorkflowModel, ExecutionModel } from 'db/client';
import { PaperEventModel } from './reliability-models';
import { PaperAccountModel, PaperLedgerModel, PaperLimitOrderModel, PaperPositionStopModel, MarketQuoteModel, ensurePaperAccount, submitPaperFill } from './paper-portfolio';
import { reconcileAccount, pauseEntries, pauseAssetEntries } from './paper-recovery';
import { placePaperLimitOrder, cancelPaperLimitOrder } from './paper-limit-orders';
import { setPaperPositionStop, processPaperPositionStops } from './paper-position-stops';
const integration = process.env.RUN_INTEGRATION_TESTS === '1' ? test : test.skip;
let userId: string, workflowId: string;
const quote = () => ({ asset: 'BTC' as const, symbol: 'BTC/USD', bid: '99', ask: '100', last: '100', capturedAt: new Date() });
beforeAll(async () => {
  if (process.env.RUN_INTEGRATION_TESTS !== '1') return;
  const url = new URL(process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0');
  url.pathname = `/trading_recovery_test_${Date.now()}`;
  await mongoose.connect(url.toString(), { serverSelectionTimeoutMS: 5000 });
  await Promise.all([PaperAccountModel.init(), PaperLedgerModel.init(), PaperLimitOrderModel.init(), PaperPositionStopModel.init(), PaperEventModel.init(), MarketQuoteModel.init(), WorkflowModel.init(), ExecutionModel.init()]);
});
beforeEach(async () => {
  if (process.env.RUN_INTEGRATION_TESTS !== '1') return;
  userId = String(new mongoose.Types.ObjectId());
  const workflow = await WorkflowModel.create({ userId, enabled: true, nodes: [{ id: 'entry', nodeId: 'lighter', type: 'lighter', position: { x: 0, y: 0 }, data: { kind: 'ACTION', metadata: { symbol: 'BTC', type: 'LONG', qty: 1 } } }], edges: [] });
  workflowId = String(workflow._id);
  await ensurePaperAccount(userId);
  expect((await reconcileAccount(userId, true)).ok).toBe(true);
  await MarketQuoteModel.findOneAndUpdate({ asset: 'BTC' }, { $set: quote() }, { upsert: true });
});
afterAll(async () => {
  if (process.env.RUN_INTEGRATION_TESTS !== '1') return;
  if (!mongoose.connection.name.startsWith('trading_recovery_test_')) throw new Error('Refusing to drop a non-test database');
  await mongoose.connection.dropDatabase(); await mongoose.disconnect();
});
const fill = (side: 'long' | 'short', reduceOnly = false, commandKey = crypto.randomUUID()) => submitPaperFill({ userId, workflowId, nodeId: 'manual', asset: 'BTC', side, quantity: '1', reduceOnly, commandKey, quote: quote() });
integration('same fill command commits once and emits transactional events', async () => {
  const id = crypto.randomUUID();
  const first = await fill('long', false, id);
  const second = await fill('long', false, id);
  expect(second.result).toEqual(first.result);
  expect(await PaperLedgerModel.countDocuments({ userId })).toBe(1);
  expect(await PaperEventModel.countDocuments({ userId, kind: 'portfolio' })).toBeGreaterThan(0);
  expect((await reconcileAccount(userId)).ok).toBe(true);
});
integration('emergency pause cancels entry reservations and permits verified exits', async () => {
  await fill('long');
  const input = { userId, workflowId, asset: 'BTC' as const, side: 'long' as const, quantity: '1', limitPrice: '80', reduceOnly: false, requestKey: 'same-order' };
  const order = await placePaperLimitOrder(input);
  expect((await placePaperLimitOrder(input)).id).toBe(order.id);
  await pauseEntries(userId, 'Test pause');
  expect((await PaperLimitOrderModel.findById(order.id))?.status).toBe('cancelled');
  expect((await cancelPaperLimitOrder(userId, order.id)).status).toBe('cancelled');
  await expect(fill('long')).rejects.toThrow('paused');
  const key = crypto.randomUUID();
  await fill('short', true, key); await fill('short', true, key);
  expect((await reconcileAccount(userId, true)).ok).toBe(true);
});
integration('balance corruption blocks resume until repaired and rechecked', async () => {
  await fill('long');
  const prior = await PaperAccountModel.findOne({ userId }).lean();
  await PaperAccountModel.updateOne({ userId }, { $set: { cashMicros: '7' } });
  expect((await reconcileAccount(userId, true)).ok).toBe(false);
  expect((await PaperAccountModel.findOne({ userId }))?.entriesPaused).toBe(true);
  await PaperAccountModel.updateOne({ userId }, { $set: { cashMicros: 'invalid-data' } });
  expect((await reconcileAccount(userId, true)).ok).toBe(false);
  await PaperAccountModel.updateOne({ userId }, { $set: { cashMicros: prior!.cashMicros } });
  expect((await reconcileAccount(userId, true)).ok).toBe(true);
});
integration('triggered stop pauses automation before closing and recovers a stale claim', async () => {
  await fill('long');
  await setPaperPositionStop({ userId, workflowId, asset: 'BTC', side: 'long', stopPrice: '95' });
  await PaperPositionStopModel.updateOne({ userId }, { $set: { status: 'triggering', triggeredAt: new Date(Date.now() - 60000) } });
  await MarketQuoteModel.updateOne({ asset: 'BTC' }, { $set: { bid: '90', ask: '91', last: '90', capturedAt: new Date() } });
  await processPaperPositionStops();
  expect((await WorkflowModel.findById(workflowId))?.enabled).toBe(false);
  expect((await PaperAccountModel.findOne({ userId }))?.positions.length).toBe(0);
  expect((await reconcileAccount(userId)).ok).toBe(true);
});
integration('asset liquidation gate pauses all matching entry workflows', async () => {
  await pauseAssetEntries(userId, 'BTC');
  expect((await WorkflowModel.findById(workflowId))?.enabled).toBe(false);
  await expect(fill('long')).rejects.toThrow('paused');
});
integration('ten enabled workflows across three assets execute once each and reconcile under shared-account contention', async () => {
  const { pollOnce } = await import('../executor/index');
  const ids: mongoose.Types.ObjectId[] = [];
  const globals = globalThis as typeof globalThis & { PAPER_PRICE_FEED?: unknown };
  const prior = globals.PAPER_PRICE_FEED;
  globals.PAPER_PRICE_FEED = { getQuote: async (asset: 'BTC' | 'ETH' | 'SOL') => ({ ...quote(), asset, symbol: `${asset}/USD` }) };
  try {
    for (let index = 0; index < 10; index++) {
      const nodes = [
        { id: 'timer', nodeId: 'timer', type: 'timer', position: { x: 0, y: 0 }, data: { kind: 'TRIGGER', metadata: { time: 10, maxRuns: 1 } } },
        { id: 'trade', nodeId: 'lighter', type: 'lighter', position: { x: 100, y: 0 }, data: { kind: 'ACTION', metadata: { type: 'LONG', qty: 0.0001, symbol: ['BTC', 'ETH', 'SOL'][index % 3] } } },
      ];
      const edges = [{ id: 'edge', source: 'timer', target: 'trade' }];
      const wf = await WorkflowModel.create({ userId, enabled: true, nodes, edges });
      ids.push(wf._id);
      await WorkflowModel.updateOne({ _id: wf._id }, { $set: { published: { _id: wf._id, userId, nodes, edges, revision: wf.revision } } });
    }
    await pollOnce();
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await ExecutionModel.countDocuments({ workflowId: { $in: ids }, status: 'success' }) === 10) break;
      await Bun.sleep(50);
    }
    expect(await ExecutionModel.countDocuments({ workflowId: { $in: ids }, status: 'success' })).toBe(10);
    expect(await PaperLedgerModel.countDocuments({ userId, kind: 'fill' })).toBe(10);
    expect((await reconcileAccount(userId)).ok).toBe(true);
  } finally { globals.PAPER_PRICE_FEED = prior; }
}, 15000);
integration('market entries older than ten seconds expire without a fill', async () => {
  const { pollOnce } = await import('../executor/index');
  const job = await ExecutionModel.create({ workflowId, kind: 'timer', status: 'pending', startTime: new Date(Date.now() - 11000), activeKey: workflowId, queueKey: `${workflowId}:old`, snapshot: { nodes: [{ type: 'lighter', data: { metadata: { reduceOnly: false } } }] } });
  await pollOnce(Date.now(), { stops: async () => {}, orders: async () => {}, schedule: async () => {} });
  expect((await ExecutionModel.findById(job._id))?.status).toBe('cancelled');
  expect(await PaperLedgerModel.countDocuments({ userId })).toBe(0);
});
