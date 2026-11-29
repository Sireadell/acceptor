// One pass case and one break case per mission job type. Telegraph is faked
// with a checker that answers from a table, so no network and no keys.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { judgeJob } from "../src/judge.js";
import { explainClaim } from "../src/compare.js";

before(() => {
  process.env.ACCEPTOR_SPLITTER = "rules";
});

// Answers keyed by claim kind and subject, shaped like real node results.
function fakeTelegraph(answers) {
  return {
    name: "telegraph",
    canCheck: (c) => Boolean(answers[`${c.kind}:${c.subject}`]),
    check: async (c) => {
      const { text = "", raw = null } = answers[`${c.kind}:${c.subject}`];
      return { source: "telegraph", intent: c.kind, priceUsd: 0.01, answer: text, supports: explainClaim(c, text, raw).supports, receipt: { mode: "recorded" } };
    },
  };
}

// Mission 10: market brief.
const briefOrder = {
  type: "market_brief",
  assets: [{ symbol: "AAPL", kind: "stock" }],
  filings: [{ company: "Apple Inc.", form: "10-K" }],
};
const briefAnswers = {
  "stock_price:AAPL": { raw: { price_usd: 230.1 } },
  "filing:Apple Inc.": { raw: { form_type: "10-K", filing_date: "2026-10-31" } },
};

test("mission 10: a correct market brief is COMPLETE", async () => {
  const r = await judgeJob(
    { order: briefOrder, deliverable: { prices: [{ symbol: "AAPL", priceUsd: 230 }], filings: [{ company: "Apple Inc.", form: "10-K", date: "2026-10-31" }] } },
    { telegraph: fakeTelegraph(briefAnswers) }
  );
  assert.equal(r.verdict, "COMPLETE", r.reason);
});

test("mission 10 break: a wrong filing date is REJECT", async () => {
  const r = await judgeJob(
    { order: briefOrder, deliverable: { prices: [{ symbol: "AAPL", priceUsd: 230 }], filings: [{ company: "Apple Inc.", form: "10-K", date: "2025-10-31" }] } },
    { telegraph: fakeTelegraph(briefAnswers) }
  );
  assert.equal(r.verdict, "REJECT");
  assert.match(r.reason, /filed on 2025-10-31/);
});

test("mission 10 break: a brief with no filing is refused, never paid", async () => {
  const r = await judgeJob({ order: briefOrder, deliverable: { prices: [{ symbol: "AAPL", priceUsd: 230 }] } }, { telegraph: fakeTelegraph(briefAnswers) });
  assert.equal(r.verdict, "REJECT");
  assert.ok(r.claims.some((c) => c.status === "missing"));
});

// Mission 09: research answer one assistant buys from another.
const researchOrder = { type: "research", requires: ["Bitcoin"] };
const researchAnswers = {
  "fact:The Bitcoin white paper was published in 2008.": { text: "Yes. It was published on 31 October 2008." },
  "fact:The Bitcoin white paper was published in 2010.": { text: "No. It was published in 2008." },
};

test("mission 09: a correct research answer is COMPLETE", async () => {
  const r = await judgeJob(
    { order: researchOrder, deliverable: { claims: ["The Bitcoin white paper was published in 2008."] } },
    { telegraph: fakeTelegraph(researchAnswers) }
  );
  assert.equal(r.verdict, "COMPLETE", r.reason);
});

test("mission 09 break: a false finding is REJECT", async () => {
  const r = await judgeJob(
    { order: researchOrder, deliverable: { claims: ["The Bitcoin white paper was published in 2010."] } },
    { telegraph: fakeTelegraph(researchAnswers) }
  );
  assert.equal(r.verdict, "REJECT");
});

// Mission 15: checkout on proof.
const cartOrder = { type: "checkout", item: "RTX 5070 Founders Edition", maxPriceUsd: 600 };
const cartAnswers = {
  "in_stock:RTX 5070 Founders Edition": { raw: { in_stock: true } },
  "shelf_price:RTX 5070 Founders Edition": { raw: { price_usd: 549.99 } },
  "url_safe:https://shop.example.com/rtx5070": { raw: { safe: true } },
  "url_safe:https://rtx-deals.example.net/buy": { raw: { verdict: "phishing" } },
};
const goodCart = { item: "RTX 5070 Founders Edition", store: "Example Shop", url: "https://shop.example.com/rtx5070", priceUsd: 549.99, inStock: true };

test("mission 15: stock, price and link confirmed is COMPLETE", async () => {
  const r = await judgeJob({ order: cartOrder, deliverable: goodCart }, { telegraph: fakeTelegraph(cartAnswers) });
  assert.equal(r.verdict, "COMPLETE", r.reason);
  const term = r.claims.find((c) => c.id === "term:price-cap");
  assert.equal(term.status, "supported");
  assert.equal(term.checks[0].priceUsd, 0);
  assert.equal(r.evidence, "recorded");
});

test("mission 15 break: a phishing checkout link is REJECT", async () => {
  const r = await judgeJob(
    { order: cartOrder, deliverable: { ...goodCart, url: "https://rtx-deals.example.net/buy" } },
    { telegraph: fakeTelegraph(cartAnswers) }
  );
  assert.equal(r.verdict, "REJECT");
  assert.match(r.reason, /checkout link/);
});

test("mission 15 break: a price over the buyer's cap is REJECT even if the store agrees", async () => {
  const answers = { ...cartAnswers, "shelf_price:RTX 5070 Founders Edition": { raw: { price_usd: 649 } } };
  const r = await judgeJob({ order: cartOrder, deliverable: { ...goodCart, priceUsd: 649 } }, { telegraph: fakeTelegraph(answers) });
  assert.equal(r.verdict, "REJECT");
  assert.match(r.reason, /over the buyer's cap/);
});

test("mission 15 break: claiming in stock when the store says sold out is REJECT", async () => {
  const answers = { ...cartAnswers, "in_stock:RTX 5070 Founders Edition": { text: "Sold out online and in stores." } };
  const r = await judgeJob({ order: cartOrder, deliverable: goodCart }, { telegraph: fakeTelegraph(answers) });
  assert.equal(r.verdict, "REJECT");
});

test("compare: out of stock is read before in stock", () => {
  const c = { kind: "in_stock", expected: { inStock: true } };
  assert.equal(explainClaim(c, "This item is out of stock.", null).supports, false);
  assert.equal(explainClaim(c, "In stock, ships today.", null).supports, true);
  assert.equal(explainClaim(c, "No data.", null).supports, null);
});

import { sellerScoreboard } from "../src/scoreboard.js";

test("mission 10 scoreboard: cost per verified correct answer, wrong sellers not rewarded", () => {
  const done = (n) => ({ verdict: "COMPLETE", claims: Array.from({ length: n }, () => ({ required: true, kind: "stock_price", status: "supported" })) });
  const bad = { verdict: "REJECT", claims: [{ required: true, kind: "stock_price", status: "contradicted" }, { required: true, kind: "order_term", status: "supported" }] };
  const rows = sellerScoreboard([
    { seller: "cheap-but-wrong", priceUsd: 1, result: bad },
    { seller: "cheap-but-wrong", priceUsd: 1, result: done(1) },
    { seller: "steady", priceUsd: 4, result: done(4) },
    { seller: "steady", priceUsd: 4, result: done(4) },
  ]);
  assert.equal(rows[0].seller, "steady");
  assert.equal(rows[0].costPerVerifiedUsd, 1);
  assert.equal(rows[1].costPerVerifiedUsd, 1);
  assert.equal(rows[1].correctShare, 0.5);
  assert.equal(rows[1].paidUsd, 1);
});

import { verdictSummary } from "../src/scoreboard.js";

test("verdict summary: reject rate over judged jobs, declines counted apart", () => {
  const s = verdictSummary([{ verdict: "COMPLETE" }, { verdict: "REJECT" }, { verdict: "HOLD" }, { verdict: "REJECT" }, { verdict: "DECLINED" }]);
  assert.equal(s.judged, 4);
  assert.equal(s.rejectRate, 0.5);
  assert.equal(s.DECLINED, 1);
});
