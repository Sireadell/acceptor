// Fair HOLD: a second source before any hold, and our own miners never asked.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { judgeJob } from "../src/judge.js";
import { telegraphChecker } from "../src/judge.js";
import { nextBestProvider, clearProviderCache } from "../src/providers.js";

before(() => {
  process.env.ACCEPTOR_SPLITTER = "rules";
});

const order = { type: "price_report", assets: [{ symbol: "AAPL", kind: "stock" }] };
const work = { prices: [{ symbol: "AAPL", priceUsd: 230 }] };

// First answer settles nothing; the second source answers as given.
function checker({ first = { supports: null }, second = null, onRecheck = () => {} } = {}) {
  return {
    name: "telegraph",
    canCheck: () => true,
    check: async () => ({ source: "telegraph", priceUsd: 0.01, receipt: { mode: "recorded", minerName: "first-miner" }, ...first }),
    recheck: async (claim, opts) => {
      onRecheck(opts);
      return second && { source: "telegraph", priceUsd: 0.01, receipt: { mode: "recorded", secondSource: { slug: "next-miner" } }, ...second };
    },
  };
}

test("second source: an unsettled claim turned COMPLETE by the next best miner", async () => {
  let asked = null;
  const r = await judgeJob({ order, deliverable: work }, { telegraph: checker({ second: { supports: true }, onRecheck: (o) => (asked = o) }) });
  assert.equal(r.verdict, "COMPLETE", r.reason);
  const claim = r.claims[0];
  assert.equal(claim.secondSourceAsked, true);
  assert.equal(claim.checks.length, 2);
  assert.equal(claim.checks[1].secondSource, true);
  assert.deepEqual(asked.exclude, ["first-miner"]);
});

test("second source: a partial first answer is settled by a complete second one", async () => {
  const r = await judgeJob({ order, deliverable: work }, { telegraph: checker({ first: { supports: true, partial: true }, second: { supports: true } }) });
  assert.equal(r.verdict, "COMPLETE", r.reason);
});

test("second source: a second answer that contradicts the work is REJECT", async () => {
  const r = await judgeJob({ order, deliverable: work }, { telegraph: checker({ second: { supports: false } }) });
  assert.equal(r.verdict, "REJECT");
});

test("second source: no answer from the second source still holds, never passes", async () => {
  const r = await judgeJob({ order, deliverable: work }, { telegraph: checker({ second: { supports: null, receipt: { error: "ENGINE_TIMEOUT" } } }) });
  assert.equal(r.verdict, "HOLD");
});

test("second source: a supported claim is not asked again (no extra spend)", async () => {
  let calls = 0;
  const r = await judgeJob({ order, deliverable: work }, { telegraph: checker({ first: { supports: true }, second: { supports: true }, onRecheck: () => calls++ }) });
  assert.equal(r.verdict, "COMPLETE");
  assert.equal(calls, 0);
});

test("second source: a disputed claim is held, not settled by a tie-break", async () => {
  const two = {
    name: "telegraph",
    canCheck: () => true,
    check: async () => ({ source: "telegraph", supports: true, conflict: true, receipt: {} }),
    recheck: async () => assert.fail("disputed claims are not re-asked"),
  };
  const r = await judgeJob({ order, deliverable: work }, { telegraph: two });
  assert.equal(r.verdict, "HOLD");
});

test("second source can be switched off", async () => {
  const r = await judgeJob({ order, deliverable: work }, { telegraph: checker({ second: { supports: true } }), secondSource: false });
  assert.equal(r.verdict, "HOLD");
});

// Rankings: a fake explorer with one round of scores.
function explorer(rows) {
  return async (url) => {
    const body = url.includes("/leaderboard/") ? { epoch: 71 } : url.includes("epoch=71") ? { total: rows.length, scores: rows } : { total: 0, scores: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  };
}

test("next best provider skips our own miners, failures and the first miner", async () => {
  clearProviderCache();
  const fetchFn = explorer([
    { intent_id: "STOCK_PRICE_US_EQUITY", miner_slug: "txlens", rank: 1, score: 0.99, failure_reason: "" },
    { intent_id: "STOCK_PRICE_US_EQUITY", miner_slug: "first-miner", rank: 2, score: 0.98, failure_reason: "" },
    { intent_id: "STOCK_PRICE_US_EQUITY", miner_slug: "broken", rank: 3, score: 0.9, failure_reason: "timeout" },
    { intent_id: "STOCK_PRICE_US_EQUITY", miner_slug: "stock-good", rank: 4, score: 0.8, failure_reason: "" },
    { intent_id: "CRYPTO_PRICE_USD", miner_slug: "other", rank: 1, score: 1, failure_reason: "" },
  ]);
  const p = await nextBestProvider("STOCK_PRICE_US_EQUITY", { exclude: ["First Miner"], fetchFn });
  assert.equal(p.slug, "stock-good");
  assert.equal(p.epoch, 71);
});

test("live recheck asks the named miner by slug through the key route", async () => {
  const urls = [];
  const fetchFn = async (url, init) => {
    urls.push(url);
    if (url.includes("/engine/escrow/balance")) return new Response("{}", { status: 200 });
    return new Response(
      JSON.stringify({ result: { intent: "STOCK_PRICE_US_EQUITY", miner_id: 55, miner_name: "stock-good", result: { price_usd: 230.4 } }, receipt: { amount_uusdc: 10000 } }),
      { status: 200 }
    );
  };
  process.env.TELEGRAPH_API_KEY = "anjoman_test_only";
  try {
    const t = telegraphChecker({ live: true, record: false, fetchFn, nextBest: async () => ({ slug: "stock-good", rank: 4, score: 0.8, epoch: 71 }) });
    const claim = { kind: "stock_price", subject: "AAPL", text: "t", expected: { priceUsd: 230, tolerancePct: 2 } };
    const c = await t.recheck(claim, { exclude: ["first-miner"] });
    assert.equal(c.supports, true);
    assert.equal(c.secondSource, true);
    assert.equal(c.receipt.secondSource.slug, "stock-good");
    assert.ok(urls[0].endsWith("/engine/ask/stock-good"));
  } finally {
    delete process.env.TELEGRAPH_API_KEY;
  }
});

test("live recheck with no other miner leaves the claim unsettled", async () => {
  const t = telegraphChecker({ live: true, record: false, nextBest: async () => null });
  const c = await t.recheck({ kind: "stock_price", subject: "AAPL", text: "t", expected: { priceUsd: 230 } });
  assert.equal(c.supports, null);
  assert.match(c.receipt.note, /No other scored miner/);
});

// ── Appeal window ─────────────────────────────────────────────────────────────
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { signAppeal, saveAppeal, validateAppeal } from "../src/appeal.js";
import { reconsiderHeld, receiptPath } from "../src/settle.js";

const seller = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());
const CONTRACT = "0x9D4277CEB09DcFE557dDd1c06a593aA740D22b92";
const EXPIRES = 2_000_000_000;

function heldReceipt({ withMissing = true } = {}) {
  return {
    version: 1,
    rail: "own",
    chainId: 84532,
    contract: CONTRACT,
    jobId: "3",
    job: { client: "0x00000000000000000000000000000000000000c1", provider: seller.address, evaluator: "0x00000000000000000000000000000000000000e1", budget: "10000000", expiredAt: EXPIRES },
    verdict: "HOLD",
    reason: "Held: 1 required claim(s) not settled.",
    claims: [
      { id: "price:AAPL", text: "AAPL is trading at about $230 (within 2%).", required: true, kind: "stock_price", status: "unchecked", checks: [{ source: "telegraph", supports: null, priceUsd: 0.01, receipt: {} }] },
      ...(withMissing ? [{ id: "filing:Apple", text: "missing", required: true, kind: "missing", missing: true, status: "missing", checks: [] }] : []),
    ],
    costUsd: 0.01,
    settlement: { action: "hold", state: "no_call" },
  };
}

function chain(status = 2) {
  const sent = [];
  return {
    sent,
    publicClient: {
      getChainId: async () => 84532,
      readContract: async () => ({ client: "0x00000000000000000000000000000000000000c1", status, provider: seller.address, expiredAt: EXPIRES, evaluator: "0x00000000000000000000000000000000000000e1", submittedAt: 1, budget: 10_000_000n, hook: "0x0000000000000000000000000000000000000000", paymentToken: "0xECc22a8F6fD62388498fBa19813E214605a2BDb3", providerAgentId: 0n, description: "{}", settledAmount: 0n, payoutReceiver: "0x0000000000000000000000000000000000000000" }),
      waitForTransactionReceipt: async () => ({ blockNumber: 9n, status: "success" }),
    },
    walletClient: { writeContract: async (call) => (sent.push(call), "0xa11") },
  };
}

const evidenceChecker = (supports) => ({ name: "telegraph", check: async (probe) => ({ source: "telegraph", priceUsd: 0.01, supports, answer: "Yes.", receipt: { mode: "recorded", question: probe.expected.source } }) });

test("appeal: a held job turned COMPLETE by the seller's evidence, paid on chain", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acceptor-appeal-"));
  const appealsDir = join(dir, "appeals");
  writeFileSync(receiptPath("own", 3, dir), JSON.stringify(heldReceipt({ withMissing: false })));
  const appeal = await signAppeal(seller, { rail: "own", chainId: 84532, contract: CONTRACT, jobId: 3, evidence: { "price:AAPL": { source: "https://www.nasdaq.com/market-activity/stocks/aapl" } } });
  saveAppeal(appeal, appealsDir);
  const { publicClient, walletClient, sent } = chain();
  const out = await reconsiderHeld({ rail: "own", cfg: { address: CONTRACT, getJobAbi: [] }, jobId: 3, publicClient, walletClient }, { checker: evidenceChecker(true), dir, appealsDir, now: EXPIRES - 60 });
  assert.equal(out.receipt.verdict, "COMPLETE", out.receipt.reason);
  assert.equal(out.receipt.appeal.before.verdict, "HOLD");
  assert.equal(out.receipt.appeal.signer, seller.address);
  assert.equal(sent[0].functionName, "complete");
  assert.equal(sent[0].args[1], out.receipt.receiptHash);
  assert.equal(JSON.parse(readFileSync(receiptPath("own", 3, dir), "utf8")).settlement.state, "settled");
});

test("appeal: evidence that contradicts the claim is REJECT", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acceptor-appeal-"));
  const appealsDir = join(dir, "appeals");
  writeFileSync(receiptPath("own", 3, dir), JSON.stringify(heldReceipt()));
  saveAppeal(await signAppeal(seller, { rail: "own", chainId: 84532, contract: CONTRACT, jobId: 3, evidence: { "price:AAPL": { source: "https://example.com/aapl" } } }), appealsDir);
  const { publicClient, walletClient, sent } = chain();
  const out = await reconsiderHeld({ rail: "own", cfg: { address: CONTRACT, getJobAbi: [] }, jobId: 3, publicClient, walletClient }, { checker: evidenceChecker(false), dir, appealsDir, now: EXPIRES - 60 });
  assert.equal(out.receipt.verdict, "REJECT");
  assert.equal(sent[0].functionName, "reject");
});

test("appeal: refused when not signed by the seller, after the window, or for a missing part", async () => {
  const held = heldReceipt();
  const ev = { "price:AAPL": { source: "https://example.com/aapl" } };
  const base = { rail: "own", chainId: 84532, contract: CONTRACT, jobId: 3 };
  const byStranger = await signAppeal(stranger, { ...base, evidence: ev });
  assert.match((await validateAppeal(byStranger, held, { now: EXPIRES })).reason, /not signed by this job's seller/);
  const late = await signAppeal(seller, { ...base, evidence: ev });
  assert.match((await validateAppeal(late, held, { now: EXPIRES + 3600 })).reason, /window closed/);
  const missingPart = await signAppeal(seller, { ...base, evidence: { "filing:Apple": { source: "https://example.com/10k" } } });
  assert.match((await validateAppeal(missingPart, held, { now: EXPIRES })).reason, /not open/);
  const badLink = await signAppeal(seller, { ...base, evidence: { "price:AAPL": { source: "file:///etc/passwd" } } });
  assert.match((await validateAppeal(badLink, held, { now: EXPIRES })).reason, /https link/);
  const tampered = { ...(await signAppeal(seller, { ...base, evidence: ev })), evidence: { "price:AAPL": { source: "https://evil.example/x" } } };
  assert.match((await validateAppeal(tampered, held, { now: EXPIRES })).reason, /not signed/);
});

test("appeal: only one per job, and a refused appeal moves no money", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acceptor-appeal-"));
  const appealsDir = join(dir, "appeals");
  writeFileSync(receiptPath("own", 3, dir), JSON.stringify(heldReceipt()));
  const a = await signAppeal(stranger, { rail: "own", chainId: 84532, contract: CONTRACT, jobId: 3, evidence: { "price:AAPL": { source: "https://example.com/a" } } });
  saveAppeal(a, appealsDir);
  assert.throws(() => saveAppeal(a, appealsDir), /One appeal per job/);
  const { publicClient, walletClient, sent } = chain();
  const out = await reconsiderHeld({ rail: "own", cfg: { address: CONTRACT, getJobAbi: [] }, jobId: 3, publicClient, walletClient }, { checker: evidenceChecker(true), dir, appealsDir, now: EXPIRES - 60 });
  assert.ok(out.refused);
  assert.equal(sent.length, 0);
});

test("appeal: a part the seller never delivered stays missing, so the buyer is refunded", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acceptor-appeal-"));
  const appealsDir = join(dir, "appeals");
  writeFileSync(receiptPath("own", 3, dir), JSON.stringify(heldReceipt()));
  saveAppeal(await signAppeal(seller, { rail: "own", chainId: 84532, contract: CONTRACT, jobId: 3, evidence: { "price:AAPL": { source: "https://example.com/aapl" } } }), appealsDir);
  const { publicClient, walletClient, sent } = chain();
  const out = await reconsiderHeld({ rail: "own", cfg: { address: CONTRACT, getJobAbi: [] }, jobId: 3, publicClient, walletClient }, { checker: evidenceChecker(true), dir, appealsDir, now: EXPIRES - 60 });
  assert.equal(out.receipt.verdict, "REJECT");
  assert.equal(sent.length, 1);
});
