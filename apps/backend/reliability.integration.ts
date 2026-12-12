import { beforeAll, afterAll, expect, test } from 'bun:test';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { UserModel, WorkflowModel } from 'db/client';
import { ensurePaperAccount, MarketQuoteModel, submitPaperFill } from '../shared/paper-portfolio';
const integration = process.env.RUN_INTEGRATION_TESTS === '1' ? test : test.skip;
let server: any, base: string, token: string, userId: string, workflowId: string;
const headers = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
beforeAll(async () => {
  if (process.env.RUN_INTEGRATION_TESTS !== '1') return;
  const url = new URL(process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017/?replicaSet=rs0');
  url.pathname = `/trading_recovery_test_api_${Date.now()}`;
  process.env.MONGO_URL = url.toString(); process.env.JWT_SECRET = 'recovery-test-secret'; process.env.CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64'); process.env.PORT = '0'; process.env.HOST = '127.0.0.1';
  const { startServer } = await import('./index');
  server = await startServer();
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const user = await UserModel.create({ username: `recovery-${Date.now()}`, password: 'test-only-not-a-credential', tokenVersion: 0 });
  userId = String(user._id);
  token = jwt.sign({ id: userId, tokenVersion: 0, purpose: 'access' }, process.env.JWT_SECRET, { issuer: 'n8n-trading-api', audience: 'n8n-trading-client', expiresIn: '5m' });
  workflowId = String((await WorkflowModel.create({ userId, enabled: true, nodes: [], edges: [] }))._id);
  await ensurePaperAccount(userId);
});
afterAll(async () => {
  if (process.env.RUN_INTEGRATION_TESTS !== '1') return;
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (!mongoose.connection.name.startsWith('trading_recovery_test_')) throw new Error('Non-test database');
  await mongoose.connection.dropDatabase(); await mongoose.disconnect();
});
integration('authenticated stream delivers quote changes within one second', async () => {
  const abort = new AbortController();
  const response = await fetch(`${base}/paper/events`, { headers: headers(), signal: abort.signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  try {
    const started = Date.now();
    await MarketQuoteModel.findOneAndUpdate({ asset: 'BTC' }, { $set: { symbol: 'BTC/USD', bid: '99', ask: '100', last: '99.5', capturedAt: new Date() } }, { upsert: true });
    let data = '';
    while (!data.includes('99.5')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('Stream ended');
      data += new TextDecoder().decode(chunk.value);
      if (Date.now() - started > 1500) throw new Error('Quote delivery exceeded responsiveness target');
    }
    expect(Date.now() - started).toBeLessThan(1000);
  } finally { abort.abort(); await reader.cancel().catch(() => {}); }
});
integration('pause/recheck and close commands are enforced through authenticated API', async () => {
  let result = await fetch(`${base}/paper/entries/recheck`, { method: 'POST', headers: headers(), body: JSON.stringify({ resume: true }) });
  expect(result.status).toBe(200);
  await submitPaperFill({ userId, workflowId, nodeId: 'open', asset: 'BTC', side: 'long', quantity: '1', reduceOnly: false, quote: { asset: 'BTC', symbol: 'BTC/USD', bid: '99', ask: '100', last: '99.5', capturedAt: new Date() } });
  const key = crypto.randomUUID();
  const close = () => fetch(`${base}/workflow/${workflowId}/paper-position/close`, { method: 'POST', headers: { ...headers(), 'Idempotency-Key': key }, body: JSON.stringify({ asset: 'BTC', side: 'long', quantity: '1' }) });
  result = await close(); expect(result.status).toBe(200); const first = await result.json();
  result = await close(); expect(result.status).toBe(200); expect(await result.json()).toEqual(first);
  result = await fetch(`${base}/paper/entries/pause`, { method: 'POST', headers: headers() }); expect(result.status).toBe(200);
  result = await fetch(`${base}/paper/portfolio`, { headers: headers() }); expect((await result.json() as any).account.entriesPaused).toBe(true);
});
