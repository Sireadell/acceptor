import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeChainNode, chainEntry, OK_TX, FAILED_TX } from './helpers.js';

const { createService } = await import('../src/service.js');
const { createServer, MAX_BODY_BYTES } = await import('../src/server.js');
const { createStore } = await import('../src/store.js');

let chain; let api; let base;

before(async () => {
  chain = await fakeChainNode();
  const service = createService({ registry: [chainEntry(chain.url)], store: createStore(':memory:') });
  api = createServer(service);
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${api.address().port}`;
});
after(() => { api.close(); chain.server.close(); });

const post = (body, headers = { 'content-type': 'application/json' }) =>
  fetch(`${base}/judge`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('GET /health says which judge core is loaded', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, judgeCore: 'stub' });
});

test('GET /checkers lists the outside plug-ins with their disclosure', async () => {
  const body = await (await fetch(`${base}/checkers`)).json();
  assert.equal(body.outside.length, 1);
  assert.equal(body.outside[0].name, 'test-chain-node');
  assert.match(body.outside[0].disclosure, /not Telegraph/);
});

test('POST /judge pays when the checked claim holds, and the receipt can be fetched', async () => {
  const res = await post({ jobId: 7, rail: 'erc8183', order: 'Send 5 test USDC and give me the hash.', deliverable: `Sent in ${OK_TX}.` });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.verdict, 'COMPLETE');
  assert.match(body.receiptId, /^rcpt_/);
  assert.equal(body.job.jobId, '7');
  const check = body.claims[0].checks[0];
  assert.equal(check.source, 'test-chain-node');
  assert.equal(check.supports, true);
  assert.equal(check.outside, true);
  assert.match(check.disclosure, /not Telegraph/);
  assert.deepEqual(body.outsideChecks, [{ source: 'test-chain-node', disclosure: check.disclosure }]);

  const again = await (await fetch(`${base}${body.receiptUrl}`)).json();
  assert.equal(again.id, body.receiptId);
  assert.equal(again.verdict, 'COMPLETE');
});

test('POST /judge refunds when a transaction said to succeed actually failed', async () => {
  const body = await (await post({ order: 'Pay the supplier.', deliverable: `Paid in ${FAILED_TX}.` })).json();
  assert.equal(body.verdict, 'REJECT');
  assert.equal(body.claims[0].checks[0].supports, false);
});

test('POST /judge holds when nothing can be checked', async () => {
  const body = await (await post({ order: 'Write a poem.', deliverable: 'Roses are red.' })).json();
  assert.equal(body.verdict, 'HOLD');
  assert.deepEqual(body.outsideChecks, []);
});

test('bad input gets a plain error message', async () => {
  let res = await post({ order: 'x' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /deliverable" is missing/);

  res = await post('{not json');
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not valid JSON/);

  res = await post({ order: 'x', deliverable: 'y' }, { 'content-type': 'text/plain' });
  assert.equal(res.status, 415);

  res = await post({ order: 'x', deliverable: 'y'.repeat(20001) });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /too long/);

  res = await post({ order: 'x', deliverable: 'y', rail: 5 });
  assert.equal(res.status, 400);
});

test('requests over the size limit are refused', async () => {
  const res = await post(JSON.stringify({ order: 'x', deliverable: 'y'.repeat(MAX_BODY_BYTES + 10) })).catch((e) => e);
  if (res instanceof Error) return; // the connection being cut after refusal is also fine
  assert.equal(res.status, 413);
});

test('receipt lookups check the id', async () => {
  assert.equal((await fetch(`${base}/receipts/not-an-id`)).status, 400);
  assert.equal((await fetch(`${base}/receipts/rcpt_doesnotexist1`)).status, 404);
  assert.equal((await fetch(`${base}/nowhere`)).status, 404);
  assert.equal((await fetch(`${base}/judge`)).status, 405);
});
