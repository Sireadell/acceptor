// The public server: limits, the caller's own Telegraph key, CORS, ledger page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, createLimiter } from '../src/server.js';

function listen(service, opts) {
  const server = createServer(service, opts);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}
const fakeService = (seen = []) => ({
  coreKind: 'real',
  isReceiptId: () => true,
  getReceipt: () => null,
  listCheckers: () => ({ outside: [] }),
  judge: async (input, ctx) => (seen.push(ctx), { id: 'rcpt_test12345678', verdict: 'HOLD', reason: 'x', claims: [] }),
});
const post = (base, body, headers = {}) => fetch(`${base}/judge`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const job = { order: 'o', deliverable: 'd' };

test('limiter: an address gets its hourly allowance, then 429, and the day has a cap', () => {
  let t = 0;
  const l = createLimiter({ perHour: 2, perDay: 3, now: () => t });
  assert.equal(l.take('a').ok, true);
  assert.equal(l.take('a').ok, true);
  assert.equal(l.take('a').ok, false);
  assert.equal(l.take('b').ok, true);
  assert.equal(l.take('c').ok, false, 'daily cap of 3 reached');
  t += 86_400_001;
  assert.equal(l.take('a').ok, true, 'a new day starts clean');
});

test('POST /judge over the limit answers 429 with a plain reason', async () => {
  const { server, base } = await listen(fakeService(), { limiter: createLimiter({ perHour: 1 }) });
  try {
    assert.equal((await post(base, job)).status, 200);
    const r = await post(base, job);
    assert.equal(r.status, 429);
    assert.match((await r.json()).error, /Limit of 1 judgements an hour/);
  } finally { server.close(); }
});

test('the caller key is passed to the judge for that request only, and never echoed back', async () => {
  const seen = [];
  const { server, base } = await listen(fakeService(seen));
  try {
    const r = await post(base, job, { 'x-telegraph-key': 'anjoman_secret_key_value' });
    const text = await r.text();
    assert.equal(seen[0].telegraphKey, 'anjoman_secret_key_value');
    assert.ok(!text.includes('anjoman_secret_key_value'));
    await post(base, job);
    assert.equal(seen[1].telegraphKey, undefined, 'the next caller does not inherit it');
  } finally { server.close(); }
});

test('CORS preflight works and the ledger page and data are served', async () => {
  const { server, base } = await listen(fakeService(), { ledger: () => ({ jobs: [], contracts: {} }) });
  try {
    const o = await fetch(`${base}/judge`, { method: 'OPTIONS' });
    assert.equal(o.status, 204);
    assert.equal(o.headers.get('access-control-allow-origin'), '*');
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Acceptor job ledger/);
    assert.deepEqual(await (await fetch(`${base}/ledger.json`)).json(), { jobs: [], contracts: {} });
  } finally { server.close(); }
});

test('POST /mcp lists the judge_job tool without a session', async () => {
  const { server, base } = await listen(fakeService());
  try {
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
    const body = await r.json();
    assert.deepEqual(body.result.tools.map((t) => t.name).sort(), ['get_receipt', 'judge_job']);
  } finally { server.close(); }
});
