// The Truvian plug-in fails closed: only a clear answer from them can support a
// claim. Everything else is "not checked".
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeChecker, TRUVIAN_BURST_PER_MIN, resetTruvianLimiter } from '../src/checkers.js';

beforeEach(() => resetTruvianLimiter());

const entry = {
  name: 'truvian-preflight', adapter: 'truvian-preflight', url: 'https://truvian.xyz/api/preflight',
  handles: ['wallet-holds', 'token-safety'], priceUsd: 0,
  disclosure: 'Outside check by Truvian, a separate Season II entry. Not counted as outside adoption.',
};
const holds = { kind: 'wallet-holds', text: 'Wallet holds 1000 tokens.', expected: { chain: 'ethereum', wallet: '0x' + '1'.repeat(40), token: '0x' + '2'.repeat(40), claimed: 1000 } };
const safety = { kind: 'token-safety', text: 'Token is safe to trade.', expected: { chain: 'ethereum', token: '0x' + '2'.repeat(40), pool: '0x' + '3'.repeat(40), tradeUsd: 1000 } };

// A fetch that serves their allowance and one preflight answer.
function fakeTruvian({ left = 5, decision = 'VERIFIED', preflightStatus = 200, statsStatus = 200 } = {}) {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/api/stats')) return new Response(JSON.stringify({ you: { checksLeftToday: left } }), { status: statsStatus });
    if (preflightStatus !== 200) return new Response('{}', { status: preflightStatus });
    return new Response(JSON.stringify({ type: 'memo', id: 'abc123', sha256: '0xaa', signer: '0xsigner', signature: '0xsig', url: 'https://truvian.xyz/preflight?m=abc123', memo: { decision } }), { status: 200 });
  };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}

for (const [claim, decision, expected] of [[holds, 'VERIFIED', true], [safety, 'HOLD', true], [holds, 'REJECT', false]]) {
  test(`truvian: ${decision} on ${claim.kind} gives supports ${expected}`, async () => {
    const f = fakeTruvian({ decision });
    try {
      const out = await makeChecker(entry).check(claim);
      assert.equal(out.supports, expected);
      assert.equal(out.receipt.memoId, 'abc123');
      assert.match(out.disclosure, /Not counted as outside adoption/);
      const sent = f.calls.find((c) => c.body)?.body;
      assert.equal(sent.mode, claim.kind === 'wallet-holds' ? 'holdings' : 'trade');
    } finally { f.restore(); }
  });
}

test('truvian: a spent free allowance means not checked, and no preflight call', async () => {
  const f = fakeTruvian({ left: 0 });
  try {
    const out = await makeChecker(entry).check(holds);
    assert.equal(out.supports, null);
    assert.match(out.answer, /allowance/);
    assert.ok(f.calls.every((c) => c.url.endsWith('/api/stats')));
  } finally { f.restore(); }
});

test('truvian: an unreadable allowance or a payment demand is never a pass', async () => {
  for (const opts of [{ statsStatus: 500 }, { preflightStatus: 402 }, { decision: 'REVIEW' }]) {
    const f = fakeTruvian(opts);
    try {
      const out = await makeChecker(entry).check(safety);
      assert.equal(out.supports, null, JSON.stringify(opts));
    } finally { f.restore(); }
  }
});

test('truvian: a claim missing its fields is not checked, and nothing is called', async () => {
  const f = fakeTruvian();
  try {
    const out = await makeChecker(entry).check({ kind: 'wallet-holds', text: 'x', expected: { chain: 'ethereum' } });
    assert.equal(out.supports, null);
    assert.equal(f.calls.length, 0);
  } finally { f.restore(); }
});

test('truvian: stays under their 3 runs a minute', async () => {
  const f = fakeTruvian();
  try {
    const c = makeChecker(entry);
    const results = [];
    for (let i = 0; i < TRUVIAN_BURST_PER_MIN + 2; i++) results.push((await c.check(holds)).supports);
    assert.ok(results.filter((r) => r === null).length >= 2, JSON.stringify(results));
  } finally { f.restore(); }
});
