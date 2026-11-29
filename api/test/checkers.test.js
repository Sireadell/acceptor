import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeChainNode, chainEntry, listen, OK_TX, FAILED_TX, MISSING_TX } from './helpers.js';

const { makeChecker, loadRegistry, DEFAULT_REGISTRY } = await import('../src/checkers.js');
const { kindsOf } = await import('../src/kinds.js');

test('claims naming a transaction hash are spotted as tx-status', () => {
  assert.deepEqual(kindsOf({ text: `Paid in ${OK_TX}` }), ['tx-status', 'tx-settled']);
  assert.deepEqual(kindsOf({ text: 'No hash here' }), []);
  assert.deepEqual(kindsOf({ text: 'x', kind: 'wallet-balance' }), ['wallet-balance']);
});

test('chain plug-in: success, failure, a claim that it failed, and not found', async () => {
  const chain = await fakeChainNode();
  try {
    const c = makeChecker(chainEntry(chain.url));
    assert.equal(c.canCheck({ text: 'Roses are red' }), false);

    let r = await c.check({ text: `Paid in ${OK_TX}` });
    assert.equal(r.supports, true);
    assert.equal(r.source, 'test-chain-node');
    assert.equal(r.intent, 'tx-status');
    assert.equal(r.receipt.status, '0x1');
    assert.match(r.disclosure, /not Telegraph/);

    r = await c.check({ text: `Paid in ${FAILED_TX}` });
    assert.equal(r.supports, false);

    r = await c.check({ text: `The refund in ${FAILED_TX} reverted` });
    assert.equal(r.supports, true);

    r = await c.check({ text: `Paid in ${MISSING_TX}` });
    assert.equal(r.supports, null);
    assert.match(r.answer, /not found/);
  } finally { chain.server.close(); }
});

test('generic http-json plug-in maps the answer and keeps the disclosure', async () => {
  const svc = await listen((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const { claim } = JSON.parse(b);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ supports: claim.kinds.includes('tx-status'), answer: 'seen it', receipt: { ref: 42 } }));
    });
  });
  try {
    const c = makeChecker({ name: 'demo-http', adapter: 'http-json', url: svc.url, handles: ['tx-status'], disclosure: 'Demo only.' });
    const r = await c.check({ text: `Paid in ${OK_TX}` });
    assert.deepEqual([r.supports, r.answer, r.receipt.ref, r.disclosure], [true, 'seen it', 42, 'Demo only.']);
  } finally { svc.server.close(); }
});

test('the shipped checkers.json loads and every entry has a disclosure', () => {
  const list = loadRegistry(DEFAULT_REGISTRY);
  assert.ok(list.length >= 1);
  for (const e of list) assert.ok(e.disclosure.length > 20);
});

test('a broken registry entry gives a plain error', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'acceptor-'));
  const file = path.join(dir, 'checkers.json');
  writeFileSync(file, JSON.stringify({ checkers: [{ name: 'x', url: 'http://a', adapter: 'http-json', handles: ['tx-status'] }] }));
  assert.throws(() => loadRegistry(file), /needs a "disclosure"/);
  writeFileSync(file, JSON.stringify({ checkers: [{ name: 'x', url: 'http://a', adapter: 'nope', handles: ['t'], disclosure: 'd' }] }));
  assert.throws(() => loadRegistry(file), /unknown adapter/);
});

const live = process.env.LIVE === '1';
test('live: the shipped Base Sepolia plug-in checks a real transaction', { skip: live ? false : 'set LIVE=1 to call the public Base Sepolia node' }, async () => {
  const [entry] = loadRegistry(DEFAULT_REGISTRY);
  const r = await makeChecker(entry).check({ text: 'Paid in 0xedc4fef7b72210380cbfa2f1ca346db8a00f57b41227f5fc008a05f097dc76f4' });
  assert.equal(r.supports, true);
  assert.equal(r.receipt.blockNumber, 64298472);
});
