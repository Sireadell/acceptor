import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeJob, telegraphChecker } from "../src/judge.js";

before(() => {
  process.env.ACCEPTOR_SPLITTER = "rules";
  delete process.env.TELEGRAPH_LIVE;
  delete process.env.TELEGRAPH_RECORD;
});

const order = { type: "due_diligence", company: "Stripe, Inc.", requires: ["registration", "sanctions"] };
const right = { registration: { jurisdiction: "Delaware", active: true }, sanctions: { match: false } };
const wrong = { registration: { jurisdiction: "Nevada", active: true }, sanctions: { match: false } };
const part = { registration: { jurisdiction: "Delaware", active: true } };

const noSpend = () => {
  throw new Error("replay mode must never call the network");
};
const replay = () => telegraphChecker({ live: false, useModel: false, fetchFn: noSpend });

test("the demo trio: right, wrong and incomplete work", async () => {
  const t = replay();
  const a = await judgeJob({ jobId: 1, rail: "virtuals", order, deliverable: right }, { telegraph: t });
  const b = await judgeJob({ jobId: 2, rail: "virtuals", order, deliverable: wrong }, { telegraph: t });
  const c = await judgeJob({ jobId: 3, rail: "virtuals", order, deliverable: part }, { telegraph: t });
  assert.equal(a.verdict, "COMPLETE");
  assert.equal(b.verdict, "REJECT");
  assert.equal(c.verdict, "HOLD");
  assert.equal(a.costUsd, 0.02);
  assert.equal(a.spentUsd, 0);
  assert.equal(a.evidence, "recorded");
});

test("interface: claims carry checks with the fixed fields", async () => {
  const r = await judgeJob({ jobId: 1, rail: "own", order, deliverable: right }, { telegraph: replay() });
  for (const k of ["verdict", "reason", "claims", "costUsd"]) assert.ok(k in r, k);
  const check = r.claims[0].checks[0];
  for (const k of ["source", "intent", "priceUsd", "answer", "supports", "receipt"]) assert.ok(k in check, k);
  assert.equal(check.receipt.mode, "recorded");
  assert.equal(check.intent, "CORPORATE_REGISTRY_LOOKUP_GENERAL");
});

test("an outside checker that disagrees turns COMPLETE into HOLD", async () => {
  const contrarian = {
    name: "contrarian",
    canCheck: (c) => c.kind === "sanctions",
    check: async () => ({ source: "contrarian", intent: "SANCTIONS", priceUsd: 0.005, answer: "match found", supports: false, receipt: { id: "x" } }),
  };
  const r = await judgeJob({ jobId: 4, rail: "virtuals", order, deliverable: right }, { telegraph: replay(), checkers: [contrarian] });
  assert.equal(r.verdict, "HOLD");
  assert.match(r.reason, /disagree/);
  assert.equal(r.costUsd, 0.025);
});

test("an outside checker that throws is recorded, not fatal", async () => {
  const broken = { name: "broken", canCheck: () => true, check: async () => { throw new Error("boom"); } };
  const r = await judgeJob({ jobId: 5, rail: "virtuals", order, deliverable: right }, { telegraph: replay(), checkers: [broken] });
  assert.equal(r.verdict, "COMPLETE");
  const failed = r.claims[0].checks.find((c) => c.source === "broken");
  assert.equal(failed.supports, null);
  assert.equal(failed.receipt.error, "CHECKER_FAILED");
});

test("no recorded answer means HOLD, and nothing is bought", async () => {
  const r = await judgeJob({ jobId: 6, rail: "virtuals", order: { ...order, company: "Unknown Co" }, deliverable: right }, { telegraph: replay() });
  assert.equal(r.verdict, "HOLD");
  assert.equal(r.claims[0].checks[0].receipt.found, false);
  assert.equal(r.spentUsd, 0);
});

test("free text with no model key is held, never passed", async () => {
  const r = await judgeJob({ jobId: 7, rail: "virtuals", order: { type: "text" }, deliverable: "looks great" }, { telegraph: replay() });
  assert.equal(r.verdict, "HOLD");
});

test("live mode pays through the given fetch and records the answer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acceptor-"));
  const fixturesPath = join(dir, "telegraph.json");
  let calls = 0;
  const fakeFetch = async (url, init) => {
    calls++;
    assert.match(url, /\/v1\/ask$/);
    assert.ok(JSON.parse(init.body).query);
    return new Response(
      JSON.stringify({
        intent: "CORPORATE_REGISTRY_LOOKUP_GENERAL",
        miner_id: 7,
        miner_name: "some-miner",
        signal_hash: "0xabc",
        cost_usd: 0.01,
        result: { summary: "Stripe, Inc. is registered in Delaware and is active." },
      }),
      { status: 200, headers: { "payment-response": "x" } }
    );
  };
  const t = telegraphChecker({ live: true, record: true, useModel: false, fixturesPath, fetchFn: fakeFetch, decode: () => ({ transaction: "0xpay" }) });
  const claim = { kind: "registration", subject: "Stripe, Inc.", text: "t", expected: { jurisdiction: "Delaware", active: true } };
  const c = await t.check(claim);
  assert.equal(calls, 1);
  assert.equal(c.supports, true);
  assert.equal(c.receipt.mode, "live");
  assert.equal(c.receipt.paymentTx, "0xpay");
  assert.equal(c.receipt.signalHash, "0xabc");
  assert.ok(existsSync(fixturesPath));
  const saved = Object.values(JSON.parse(readFileSync(fixturesPath, "utf8")).answers)[0];
  assert.equal(saved.origin, "live");

  // and the saved answer replays for free
  const again = await telegraphChecker({ live: false, useModel: false, fixturesPath }).check(claim);
  assert.equal(again.receipt.mode, "recorded");
  assert.equal(again.receipt.origin, "live");
  assert.equal(again.supports, true);
});

test("live mode is off unless TELEGRAPH_LIVE is exactly 1", async () => {
  process.env.TELEGRAPH_LIVE = "true";
  try {
    const c = await telegraphChecker({ useModel: false, fetchFn: noSpend }).check({ kind: "sanctions", subject: "Stripe, Inc.", expected: { match: false } });
    assert.equal(c.receipt.mode, "recorded");
  } finally {
    delete process.env.TELEGRAPH_LIVE;
  }
});

test("a refused question (422) is free and leaves the claim open", async () => {
  const fakeFetch = async () => new Response(JSON.stringify({ warnings: ["no miner"] }), { status: 422 });
  const c = await telegraphChecker({ live: true, useModel: false, fetchFn: fakeFetch }).check({ kind: "sanctions", subject: "X", expected: { match: false } });
  assert.equal(c.supports, null);
  assert.equal(c.priceUsd, 0);
  assert.equal(c.receipt.error, "REQUEST_REFUSED");
});
