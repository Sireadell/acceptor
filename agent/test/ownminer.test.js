// Our own Telegraph miners never count as evidence for our own verdicts.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { telegraphChecker, fixtureKey, isOwnMiner } from "../src/telegraph-checker.js";
import { routeClaim } from "../src/intents.js";
import { judgeJob } from "../src/judge.js";

before(() => {
  process.env.ACCEPTOR_SPLITTER = "rules";
});

const claim = { kind: "stock_price", subject: "AAPL", text: "t", expected: { priceUsd: 230, tolerancePct: 2 } };

function fixturesFor(minerName, minerId) {
  const route = routeClaim(claim);
  const file = join(mkdtempSync(join(tmpdir(), "acceptor-own-")), "f.json");
  const entry = (name, id) => ({ origin: "live", body: { intent: route.intent, miner_id: id, miner_name: name, result: { price_usd: 230.1 } }, paymentReceipt: { amount_uusdc: 10000 } });
  writeFileSync(file, JSON.stringify({ answers: { [fixtureKey(route.intent, route.question)]: entry(minerName, minerId), [`second|${fixtureKey(route.intent, route.question)}`]: { ...entry("Other Miner", 55), secondSource: { slug: "other-miner" } } } }));
  return file;
}

test("an answer from our own miner is kept but does not support the claim", async () => {
  const c = telegraphChecker({ live: false, useModel: false, fixturesPath: fixturesFor("TxLens", 9002) });
  const out = await c.check(claim);
  assert.equal(out.supports, null);
  assert.equal(out.ownMiner, true);
  assert.match(out.receipt.matchNote, /our own miners/);
});

test("the same answer from another miner does support it", async () => {
  const out = await telegraphChecker({ live: false, useModel: false, fixturesPath: fixturesFor("CoinGecko Crypto Price", 77) }).check(claim);
  assert.equal(out.supports, true);
  assert.equal(out.ownMiner, undefined);
});

test("when the router picked our miner, the second source settles the claim", async () => {
  const telegraph = telegraphChecker({ live: false, useModel: false, fixturesPath: fixturesFor("Telegraph Sentinel", 94217603) });
  const r = await judgeJob({ order: { type: "price_report", assets: [{ symbol: "AAPL", kind: "stock" }] }, deliverable: { prices: [{ symbol: "AAPL", priceUsd: 230 }] } }, { telegraph });
  assert.equal(r.verdict, "COMPLETE", r.reason);
  const checks = r.claims[0].checks;
  assert.equal(checks[0].ownMiner, true);
  assert.equal(checks[1].secondSource, true);
});

test("our own miner alone never passes a job", async () => {
  const file = fixturesFor("TxLens", 9002);
  const telegraph = telegraphChecker({ live: false, useModel: false, fixturesPath: file });
  const r = await judgeJob({ order: { type: "price_report", assets: [{ symbol: "AAPL", kind: "stock" }] }, deliverable: { prices: [{ symbol: "AAPL", priceUsd: 230 }] } }, { telegraph, secondSource: false });
  assert.equal(r.verdict, "HOLD");
});

test("own miner detection by id and by name", () => {
  assert.equal(isOwnMiner({ miner_id: 9002 }), true);
  assert.equal(isOwnMiner({ miner_name: "TxLens" }), true);
  assert.equal(isOwnMiner({ miner_name: "Telegraph Sentinel" }), true);
  assert.equal(isOwnMiner({ miner_id: 80004, miner_name: "DexScreener Token Boosts" }), false);
});
