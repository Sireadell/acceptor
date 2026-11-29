import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, claimStatus } from "../src/verdict.js";

const claim = (text, supports, extra = {}) => ({
  text,
  required: true,
  checks: supports.map((s) => ({ supports: s })),
  ...extra,
});

test("COMPLETE only when every required claim is supported", () => {
  assert.equal(decide([claim("a", [true]), claim("b", [true, true])]).verdict, "COMPLETE");
});

test("REJECT when a required claim is contradicted", () => {
  const r = decide([claim("a", [true]), claim("b", [false])]);
  assert.equal(r.verdict, "REJECT");
  assert.match(r.reason, /"b"/);
});

test("REJECT wins over a claim that is still open", () => {
  assert.equal(decide([claim("a", [false]), claim("b", [null])]).verdict, "REJECT");
});

test("HOLD when two checks disagree", () => {
  const c = claim("a", [true, false]);
  assert.equal(claimStatus(c), "disputed");
  assert.equal(decide([c]).verdict, "HOLD");
});

test("HOLD when evidence is missing", () => {
  assert.equal(decide([claim("a", [null])]).verdict, "HOLD");
  assert.equal(decide([claim("a", [])]).verdict, "HOLD");
});

test("REJECT when a required part was never delivered, even if the rest is supported", () => {
  assert.equal(decide([claim("a", [true]), { text: "b", required: true, missing: true, checks: [] }]).verdict, "REJECT");
});

test("never a silent pass: no required claims is HOLD", () => {
  assert.equal(decide([]).verdict, "HOLD");
  assert.equal(decide([claim("opt", [true], { required: false })]).verdict, "HOLD");
});

test("a contradicted optional claim does not reject the job", () => {
  assert.equal(decide([claim("a", [true]), claim("opt", [false], { required: false })]).verdict, "COMPLETE");
});

test("a partial check holds, a conflicting check is disputed", () => {
  const partial = { text: "p", required: true, checks: [{ supports: true, partial: true }] };
  const conflict = { text: "c", required: true, checks: [{ supports: true, conflict: true }] };
  assert.equal(claimStatus(partial), "partial");
  assert.equal(claimStatus(conflict), "disputed");
  assert.equal(decide([partial]).verdict, "HOLD");
  assert.equal(decide([conflict]).verdict, "HOLD");
});
