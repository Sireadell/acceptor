import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { judgeJob, telegraphChecker } from "../src/judge.js";

before(() => {
  process.env.ACCEPTOR_SPLITTER = "rules";
  delete process.env.TELEGRAPH_LIVE;
  delete process.env.TELEGRAPH_RECORD;
  delete process.env.TELEGRAPH_API_KEY;
  delete process.env.ANJOMAN_API_KEY;
  delete process.env.TELEGRAPH_PAYER_KEY;
  process.env.ACCEPTOR_ENV_FILE = join(tmpdir(), "acceptor-no-such.env");
});

// A node reply as the Anjoman backend hands it back: { result: <node body>, receipt }.
function keyReply(result, fulfillment, extra = {}) {
  return new Response(
    JSON.stringify({
      result: {
        intent: "CORPORATE_REGISTRY_LOOKUP_GENERAL",
        miner_id: 7,
        miner_name: "some-miner",
        signal_hash: "0xabc",
        cost_usd: 0.01,
        result,
        fulfillment,
        ...extra,
      },
      receipt: { receipt_hash: "0xr1", amount_uusdc: 10000 },
    }),
    { status: 200 }
  );
}
const registryClaim = { kind: "registration", subject: "Stripe, Inc.", text: "t", expected: { jurisdiction: "Delaware", active: true } };
const withKey = async (fn) => {
  process.env.TELEGRAPH_API_KEY = "anjoman_test_only";
  try {
    return await fn();
  } finally {
    delete process.env.TELEGRAPH_API_KEY;
  }
};

const order = { type: "due_diligence", company: "Stripe, Inc.", requires: ["registration", "sanctions"] };
const right = { registration: { jurisdiction: "Delaware", active: true }, sanctions: { match: false } };
const wrong = { registration: { jurisdiction: "Nevada", active: true }, sanctions: { match: false } };
const part = { registration: { jurisdiction: "Delaware", active: true } };

const noSpend = () => {
  throw new Error("replay mode must never call the network");
};
const TEST_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "telegraph.json");
const replay = () => telegraphChecker({ live: false, useModel: false, fetchFn: noSpend, fixturesPath: TEST_FIXTURES });

test("the demo trio: right, wrong and incomplete work (incomplete is refunded at once)", async () => {
  const t = replay();
  const a = await judgeJob({ jobId: 1, rail: "virtuals", order, deliverable: right }, { telegraph: t });
  const b = await judgeJob({ jobId: 2, rail: "virtuals", order, deliverable: wrong }, { telegraph: t });
  const c = await judgeJob({ jobId: 3, rail: "virtuals", order, deliverable: part }, { telegraph: t });
  assert.equal(a.verdict, "COMPLETE");
  assert.equal(b.verdict, "REJECT");
  assert.equal(c.verdict, "REJECT");
  assert.ok(c.claims.some((x) => x.status === "missing"));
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
    assert.equal(url, "https://backend.telegraphprotocol.com/engine/ask");
    assert.equal(init.headers.Authorization, "Bearer anjoman_test_only");
    assert.ok(JSON.parse(init.body).query);
    return keyReply(
      { summary: "Stripe, Inc. is registered in Delaware and is active." },
      {
        status: "complete",
        provenance: { jurisdiction: 7, status: 7 },
        payments: [{ miner_id: 7, miner_name: "some-miner", amount_uusdc: 10000, receipt_hash: "0xr1" }],
      }
    );
  };
  const claim = registryClaim;
  const balanceFetchFn = async (url) => {
    assert.match(url, /\/engine\/escrow\/balance$/);
    return new Response(JSON.stringify({ effectiveBalance: "4.99", escrowBalance: "5", unbilled: "0.01" }), { status: 200 });
  };
  const c = await withKey(() => telegraphChecker({ live: true, record: true, useModel: false, fixturesPath, fetchFn: fakeFetch, balanceFetchFn }).check(claim));
  assert.equal(c.receipt.accountAfter.unbilledUsd, 0.01);
  const ledger = JSON.parse(readFileSync(fixturesPath, "utf8")).ledger;
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].receiptUsd, 0.01);
  assert.equal(ledger[0].unbilledUsd, 0.01);
  assert.equal(calls, 1);
  assert.equal(c.supports, true);
  assert.equal(c.priceUsd, 0.01);
  assert.equal(c.partial, false);
  assert.equal(c.receipt.mode, "live");
  assert.equal(c.receipt.payMode, "key");
  assert.equal(c.receipt.fulfillment.status, "complete");
  assert.equal(c.receipt.fulfillment.payments[0].minerName, "some-miner");
  assert.deepEqual(c.receipt.fulfillment.provenance, { jurisdiction: 7, status: 7 });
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

test("a refusal (empty balance) is free and leaves the claim open", async () => {
  const fakeFetch = async () => new Response(JSON.stringify({ message: "insufficient escrow balance" }), { status: 402 });
  const c = await withKey(() =>
    telegraphChecker({ live: true, useModel: false, fetchFn: fakeFetch }).check({ kind: "sanctions", subject: "X", expected: { match: false } })
  );
  assert.equal(c.supports, null);
  assert.equal(c.priceUsd, 0);
  assert.equal(c.receipt.error, "BALANCE_TOO_LOW");
  assert.match(c.receipt.note, /Nothing was charged/);
});

test("live mode with no key or wallet buys nothing and holds", async () => {
  const c = await telegraphChecker({ live: true, useModel: false, fetchFn: noSpend }).check(registryClaim);
  assert.equal(c.receipt.error, "PAYMENT_NOT_CONFIGURED");
  assert.equal(c.supports, null);
});

test("a partial answer holds the job even when the part it gave agrees", async () => {
  const fakeFetch = async () =>
    keyReply({ summary: "Stripe, Inc. is registered in Delaware, status active." }, { status: "partial", missing_ids: ["status_date"], payments: [] });
  const t = await withKey(async () => telegraphChecker({ live: true, useModel: false, fetchFn: fakeFetch }));
  const r = await withKey(() =>
    judgeJob({ jobId: 8, rail: "virtuals", order, deliverable: right }, { telegraph: t, checkers: [] })
  );
  assert.equal(r.verdict, "HOLD");
  assert.equal(r.claims[0].status, "partial");
  assert.match(r.reason, /only part/);
  assert.deepEqual(r.claims[0].checks[0].receipt.fulfillment.missing, ["status_date"]);
});

test("miners that disagree inside one ask hold the job", async () => {
  const fakeFetch = async () =>
    keyReply(
      { summary: "Stripe, Inc. is registered in Delaware, status active." },
      { status: "complete", conflicts: [{ field: "jurisdiction", values: { 7: "Delaware", 9: "California" } }], payments: [] }
    );
  const r = await withKey(async () =>
    judgeJob({ jobId: 9, rail: "virtuals", order, deliverable: right }, { telegraph: telegraphChecker({ live: true, useModel: false, fetchFn: fakeFetch }) })
  );
  assert.equal(r.verdict, "HOLD");
  assert.equal(r.claims[0].status, "disputed");
});

test("a REJECT still wins over a partial claim elsewhere", async () => {
  const fakeFetch = async (_u, init) => {
    const q = JSON.parse(init.body).query;
    return q.startsWith("Look up")
      ? keyReply({ summary: "Stripe, Inc. is a Delaware corporation, active." }, { status: "complete", payments: [] })
      : keyReply({ summary: "No match on OFAC." }, { status: "partial", payments: [] });
  };
  const r = await withKey(async () =>
    judgeJob({ jobId: 10, rail: "virtuals", order, deliverable: wrong }, { telegraph: telegraphChecker({ live: true, useModel: false, fetchFn: fakeFetch }) })
  );
  assert.equal(r.verdict, "REJECT");
});

test("wallet mode answers the 402 challenge with a signed escrow header", async () => {
  const { privateKeyToAccount } = await import("viem/accounts");
  const { askWithWallet } = await import("../src/telegraph.js");
  const account = privateKeyToAccount("0x" + "11".repeat(32));
  const seen = [];
  const challenge = {
    x402Version: 2,
    accepts: [{ scheme: "escrow", network: "eip155:11155111", payTo: "0x000000000000000000000000000000000000dEaD", amount: "260000", extra: { message: "Telegraph ask from {from} nonce {nonce} valid {validAfter}-{validBefore}" } }],
  };
  const fakeFetch = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body), pay: init.headers["X-PAYMENT"] });
    if (!init.headers["X-PAYMENT"]) return new Response(JSON.stringify(challenge), { status: 402 });
    return new Response(JSON.stringify({ intent: "X", result: "ok", fulfillment: { status: "complete", payments: [{ amount_uusdc: 10000 }] } }), { status: 200 });
  };
  const out = await askWithWallet("q?", { fetchFn: fakeFetch, account });
  assert.equal(seen.length, 2);
  assert.equal(seen[0].url, "https://devnode.telegraphprotocol.com/engine/v1/ask");
  assert.equal(seen[0].body.max_budget_usdc, 260000);
  const env = JSON.parse(Buffer.from(seen[1].pay, "base64").toString("utf8"));
  assert.equal(env.scheme, "escrow");
  assert.equal(env.payload.authorization.from, account.address);
  assert.match(env.payload.signature, /^0x[0-9a-f]{130}$/);
  assert.equal(out.mode, "wallet");
});

test("the API key is read from an env file by name only", async () => {
  const { readEnvValue } = await import("../src/telegraph.js");
  const dir = mkdtempSync(join(tmpdir(), "acceptor-env-"));
  const f = join(dir, ".env");
  writeFileSync(f, 'OTHER=1\nTELEGRAPH_API_KEY="anjoman_abc"\nJUDGE_KEY=0x1\n');
  assert.equal(readEnvValue("TELEGRAPH_API_KEY", f), "anjoman_abc");
  assert.equal(readEnvValue("MISSING", f), "");
});

test("the backend's 400 for an empty balance is read as BALANCE_TOO_LOW", async () => {
  const fakeFetch = async () =>
    new Response(JSON.stringify({ message: "Insufficient escrow balance: you have $0.000000 effective, this call costs $0.260000." }), { status: 400 });
  const c = await withKey(() => telegraphChecker({ live: true, useModel: false, fetchFn: fakeFetch }).check(registryClaim));
  assert.equal(c.receipt.error, "BALANCE_TOO_LOW");
  assert.equal(c.priceUsd, 0);
});

test("key-mode reply with no fulfillment block: paid miner comes from the receipt", async () => {
  const { readFulfillment } = await import("../src/telegraph.js");
  const f = readFulfillment(
    { miner_id: "302", miner_name: "orchestrator", result: { matched: false, parts: [{ part: "p", intent: "SANCTIONS_SCREENING_MATCH_GENERAL", miner: "praman-compliance-miner" }] }, field_status: { matched: "ok", lists: "missing" } },
    { receipt_hash: "0xr", miner: "6204", amount_uusdc: "10000" }
  );
  assert.equal(f.status, "answered");
  assert.equal(f.complete, null);
  assert.deepEqual(f.payments, [{ minerId: "6204", minerName: null, amountUsd: 0.01, receiptHash: "0xr" }]);
  assert.equal(f.answeredBy.parts[0].miner, "praman-compliance-miner");
  assert.equal(f.priceUsd, 0.01);
  assert.equal(f.fieldStatus.lists, "missing");
});

test("registry claims send the intent and its params; the node still picks the miner", async () => {
  let sent;
  const fakeFetch = async (_u, init) => {
    sent = JSON.parse(init.body);
    return keyReply({ legal_name: "Stripe, Inc.", active: true, jurisdiction: "US-DE" }, undefined);
  };
  const c = await withKey(() => telegraphChecker({ live: true, useModel: false, fetchFn: fakeFetch }).check(registryClaim));
  assert.equal(sent.intent, "CORPORATE_REGISTRY_LOOKUP_GENERAL");
  assert.deepEqual(sent.params, { company: "Stripe, Inc.", jurisdiction: "Delaware" });
  assert.equal(sent.miner, undefined);
  assert.equal(c.supports, true);
});

test("a third miner is asked when the second source settled nothing", async () => {
  const asked = [];
  const tg = {
    name: "telegraph",
    canCheck: () => true,
    check: async () => ({ source: "telegraph", priceUsd: 0.01, supports: null, answer: "Unverified", receipt: { mode: "recorded", minerName: "first" } }),
    recheck: async (_c, { attempt }) => {
      asked.push(attempt);
      return attempt === 1
        ? { source: "telegraph", priceUsd: 0.01, supports: null, answer: "[1,2,3]", receipt: { mode: "recorded", secondSource: { slug: "junk" } } }
        : { source: "telegraph", priceUsd: 0.01, supports: false, answer: "No. It was 2022.", receipt: { mode: "recorded", secondSource: { slug: "good" } } };
    },
  };
  const r = await judgeJob({ order: { type: "research", requires: ["Ethereum"] }, deliverable: { claims: ["Ethereum moved to proof of stake in 2019."] } }, { telegraph: tg, splitter: undefined });
  assert.deepEqual(asked, [1, 2]);
  assert.equal(r.verdict, "REJECT");
});

test("a counterparty check is a required claim only when the order asks for one, and a missing one is REJECT", async () => {
  const { splitClaims } = await import("../src/claims.js");
  const order = { type: "due_diligence", company: "Acme Inc.", jurisdiction: "United States", requires: ["counterparty_check"] };
  const has = await splitClaims(order, { company: "Acme Inc.", counterparty: { recommendation: "proceed" } }, { splitter: "rules" });
  const c = has.claims.find((x) => x.kind === "counterparty-diligence");
  assert.equal(c.required, true);
  assert.equal(c.expected.recommendation, "PROCEED");
  assert.equal(c.expected.jurisdiction, "United States");
  const none = await splitClaims(order, { company: "Acme Inc." }, { splitter: "rules" });
  assert.ok(none.claims.some((x) => x.id === "counterparty" && x.missing));
  const optional = await splitClaims({ ...order, requires: ["registration"] }, { company: "Acme Inc.", counterparty: { recommendation: "PROCEED" } }, { splitter: "rules" });
  assert.equal(optional.claims.find((x) => x.kind === "counterparty-diligence").required, false);
});
