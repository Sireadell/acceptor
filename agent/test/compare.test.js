import { test } from "node:test";
import assert from "node:assert/strict";
import { compareRegistration, compareSanctions, comparePrice, compareYesNo, parsePrice } from "../src/compare.js";

const reg = (jurisdiction, active = true) => ({ kind: "registration", expected: { jurisdiction, active } });

test("registration: matching jurisdiction and active status supports", () => {
  assert.equal(compareRegistration(reg("Delaware"), "Acme Inc. is a Delaware corporation, status active.", null), true);
});

test("registration: other jurisdiction contradicts", () => {
  assert.equal(compareRegistration(reg("Nevada"), "Acme Inc. is a Delaware corporation, status active.", null), false);
});

test("registration: dissolved company contradicts an active claim", () => {
  assert.equal(compareRegistration(reg("Delaware"), "Registered in Delaware. Status: dissolved.", null), false);
});

test("registration: West Virginia is not read as Virginia", () => {
  assert.equal(compareRegistration(reg("Virginia"), "Incorporated in West Virginia, active.", null), false);
  assert.equal(compareRegistration(reg("West Virginia"), "Incorporated in West Virginia, active.", null), true);
});

test("registration: not found contradicts, vague answer is unsettled", () => {
  assert.equal(compareRegistration(reg("Delaware"), "No record found for that name.", null), false);
  assert.equal(compareRegistration(reg("Delaware"), "I could not reach the registry right now.", null), null);
});

test("registration: raw fields are used when present", () => {
  assert.equal(compareRegistration(reg("Delaware"), "see data", { jurisdiction: "DE - Delaware", status: "Active" }), true);
});

test("sanctions: raw match flag and text both work", () => {
  const clean = { kind: "sanctions", expected: { match: false } };
  assert.equal(compareSanctions(clean, "", { match: false }), true);
  assert.equal(compareSanctions(clean, "", { match_count: 2 }), false);
  assert.equal(compareSanctions(clean, "No match on OFAC SDN.", null), true);
  assert.equal(compareSanctions(clean, "Listed on the OFAC SDN list.", null), false);
  assert.equal(compareSanctions(clean, "Service unavailable.", null), null);
});

test("price: within tolerance supports, outside contradicts", () => {
  const c = { kind: "stock_price", expected: { priceUsd: 100, tolerancePct: 2 } };
  assert.equal(comparePrice(c, "AAPL is trading at $101.50", null), true);
  assert.equal(comparePrice(c, "AAPL is trading at $130", null), false);
  assert.equal(comparePrice(c, "", { price: 99 }), true);
  assert.equal(comparePrice(c, "price unknown", null), null);
  assert.equal(parsePrice("about 64,250.5 USD", null), 64250.5);
});

test("yes/no answers", () => {
  assert.equal(compareYesNo({}, "Yes. It launched in 2011."), true);
  assert.equal(compareYesNo({}, "No, that is wrong."), false);
  assert.equal(compareYesNo({}, "It depends."), null);
});

import { explainClaim, normaliseName, expandJurisdictionCodes } from "../src/compare.js";

test("registry codes like US-DE are read as the state", () => {
  assert.equal(expandJurisdictionCodes("US-DE"), "Delaware (US-DE)");
  assert.equal(compareRegistration(reg("Delaware"), "", { active: true, jurisdiction: "US-DE" }), true);
  assert.equal(compareRegistration(reg("Nevada"), "", { active: true, jurisdiction: "US-DE" }), false);
});

test("the registry's active flag wins over its text", () => {
  assert.equal(compareRegistration(reg("Delaware"), "", { active: false, jurisdiction: "US-DE" }), false);
});

test("an answer about a different company cannot settle the claim", () => {
  const claim = { kind: "registration", subject: "Stripe, Inc.", expected: { jurisdiction: "Delaware", active: true } };
  const other = explainClaim(claim, "", { legal_name: "STRIPE GLOBAL HOLDINGS INC.", active: true, jurisdiction: "US-DE" });
  assert.equal(other.supports, null);
  assert.match(other.note, /STRIPE GLOBAL HOLDINGS INC\./);
  const same = explainClaim(claim, "", { legal_name: "STRIPE, INC", active: true, jurisdiction: "US-DE" });
  assert.equal(same.supports, true);
  assert.equal(normaliseName("The Stripe Inc."), "stripe");
});

test("sanctions: the real reply shape (matched, and fields inside parts)", () => {
  const clean = { kind: "sanctions", expected: { match: false } };
  assert.equal(compareSanctions(clean, "", { name: "Stripe Inc", matched: false, matches: null }), true);
  assert.equal(compareSanctions(clean, "", { parts: [{ fields: { matched: true } }] }), false);
});
