import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stableStringify, receiptHash, parseOrder, storeDeliverable, resolveDeliverable } from "../src/settle.js";

test("stable JSON does not depend on key order", () => {
  assert.equal(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] }), stableStringify({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test("receipt hash ignores the settlement block and changes with the verdict", () => {
  const r = { jobId: "1", verdict: "COMPLETE", claims: [] };
  const h = receiptHash(r);
  assert.equal(receiptHash({ ...r, settlement: { tx: "0x1" }, receiptHash: h }), h);
  assert.notEqual(receiptHash({ ...r, verdict: "REJECT" }), h);
});

test("order is read from the job description, JSON or plain text", () => {
  assert.equal(parseOrder('{"type":"due_diligence"}').type, "due_diligence");
  assert.deepEqual(parseOrder("write me a report"), { type: "text", text: "write me a report" });
});

test("delivered work is found by hash and checked against it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acceptor-d-"));
  const hash = storeDeliverable({ registration: { jurisdiction: "Delaware" } }, dir);
  const ok = await resolveDeliverable(hash, { dir, baseUrl: "" });
  assert.equal(ok.integrity, "match");
  assert.equal(ok.deliverable.registration.jurisdiction, "Delaware");

  writeFileSync(join(dir, `${hash}.json`), '{"registration":{"jurisdiction":"Nevada"}}');
  assert.equal((await resolveDeliverable(hash, { dir, baseUrl: "" })).integrity, "mismatch");
  assert.equal((await resolveDeliverable("0x" + "0".repeat(64), { dir, baseUrl: "" })).integrity, "not_found");
});

test("ledger line shows the receipts total next to the account's unbilled figure", async () => {
  const { ledgerLine } = await import("../src/ledger.js");
  const dir = mkdtempSync(join(tmpdir(), "acceptor-l-"));
  const f = join(dir, "t.json");
  writeFileSync(f, JSON.stringify({ answers: {}, ledger: [{ event: "baseline", unbilledUsd: 0 }, { receiptUsd: 0.01, unbilledUsd: 0.01 }, { receiptUsd: 0.01, unbilledUsd: 0.03 }] }));
  const line = ledgerLine(f);
  assert.match(line, /2 asks, receipts total \$0\.02/);
  assert.match(line, /\$0\.03 unbilled/);
  assert.match(line, /gap of \$0\.01/);
});
