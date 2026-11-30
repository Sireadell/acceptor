import { test } from "node:test";
import assert from "node:assert/strict";
import { splitByRules, splitClaims } from "../src/claims.js";

const order = { type: "due_diligence", company: "Acme Inc.", requires: ["registration", "sanctions"] };

test("due diligence work splits into a registry claim and a sanctions claim", () => {
  const claims = splitByRules(order, { registration: { jurisdiction: "Delaware", active: true }, sanctions: { match: false } });
  assert.deepEqual(claims.map((c) => c.kind), ["registration", "sanctions"]);
  assert.ok(claims.every((c) => c.required));
  assert.equal(claims[0].expected.jurisdiction, "Delaware");
});

test("a part the order asked for but the work left out becomes a missing claim", () => {
  const claims = splitByRules(order, JSON.stringify({ registration: { jurisdiction: "Delaware", active: true } }));
  const miss = claims.find((c) => c.kind === "missing");
  assert.ok(miss && miss.required && miss.missing);
});

test("price report: one claim per asset, missing price flagged", () => {
  const claims = splitByRules(
    { type: "price_report", assets: [{ symbol: "AAPL", kind: "stock" }, { symbol: "BTC", kind: "crypto", name: "Bitcoin" }, { symbol: "MSFT" }] },
    { prices: [{ symbol: "AAPL", priceUsd: 200 }, { symbol: "btc", priceUsd: 60000 }] }
  );
  assert.deepEqual(claims.map((c) => c.kind), ["stock_price", "crypto_price", "missing"]);
  assert.equal(claims[1].subject, "Bitcoin");
});

test("research: each listed claim is checked, optional ones marked", () => {
  const claims = splitByRules({ type: "research" }, { claims: ["Paris is in France", { text: "x", required: false, web: true }] });
  assert.equal(claims.length, 2);
  assert.equal(claims[1].kind, "web_fact");
  assert.equal(claims[1].required, false);
});

test("free text without a model key cannot pass", () => {
  const claims = splitByRules({ type: "text" }, "A long essay about suppliers.");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].kind, "unsplit");
  assert.equal(claims[0].required, true);
});

test("model splitter is used when given, and its claims are normalised", async () => {
  const ask = async () => ({
    text: '```json\n{"claims":[{"text":"Acme is in Delaware","required":true,"kind":"registration","subject":"Acme","expected":{"jurisdiction":"Delaware","active":true}}]}\n```',
  });
  const { claims, splitter } = await splitClaims(order, "free text", { ask });
  assert.equal(splitter.method, "model");
  assert.equal(claims[0].kind, "registration");
});

test("model failure falls back to rules and says so", async () => {
  const ask = async () => {
    throw new Error("HTTP 500");
  };
  const { claims, splitter } = await splitClaims(order, { registration: { jurisdiction: "Delaware" }, sanctions: { match: false } }, { ask });
  assert.equal(splitter.method, "rules");
  assert.match(splitter.note, /HTTP 500/);
  assert.equal(claims.length, 2);
});

test("research: a finding with a structured kind keeps it, free text still works", () => {
  const claims = splitByRules(
    { type: "research", requires: ["Apple"] },
    { claims: [{ text: "Apple Inc. has no match on sanctions lists.", kind: "sanctions", subject: "Apple Inc.", expected: { match: false } }, "Paris is in France"] }
  );
  assert.deepEqual(claims.map((c) => c.kind), ["sanctions", "fact"]);
  assert.equal(claims[0].subject, "Apple Inc.");
  assert.deepEqual(claims[0].expected, { match: false });
  assert.equal(claims.length, 2);
});
