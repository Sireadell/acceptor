import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, parseAbi } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { receiptHash, signReceipt } from "../src/settle.js";
import { verifyReceipt, txHashFrom } from "../src/verify-receipt.js";

const abi = parseAbi(["function complete(uint256 jobId, bytes32 reason, bytes optParams)", "function reject(uint256 jobId, bytes32 reason, bytes optParams)"]);
const judge = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const CONTRACT = "0x9D4277CEB09DcFE557dDd1c06a593aA740D22b92";
const TX = "0x" + "ab".repeat(32);

async function signedReceipt(verdict = "COMPLETE", signer = judge) {
  const r = { version: 1, rail: "own", chainId: 84532, contract: CONTRACT, jobId: "7", job: { evaluator: judge.address }, verdict, reason: "r", claims: [] };
  r.receiptHash = receiptHash(r);
  await signReceipt(r, { account: signer, signMessage: (a) => signer.signMessage(a) });
  return r;
}

function net(receipt, { fn = receipt.verdict === "COMPLETE" ? "complete" : "reject", from = judge.address, to = CONTRACT, jobId = 7n, reason = receipt.receiptHash, status = "success" } = {}) {
  return {
    getTransaction: async () => ({ to, from, input: encodeFunctionData({ abi, functionName: fn, args: [jobId, reason, "0x"] }) }),
    getTransactionReceipt: async () => ({ status, blockNumber: 5n }),
  };
}

test("a signed receipt and its settlement transaction MATCH", async () => {
  const r = await signedReceipt();
  const v = await verifyReceipt(r, `https://sepolia.basescan.org/tx/${TX}`, { publicClient: net(r) });
  assert.equal(v.match, true, v.problems.join("; "));
  assert.match(v.notes.join(" "), /signed by the judge/);
});

test("a rejected receipt matches a reject call", async () => {
  const r = await signedReceipt("REJECT");
  assert.equal((await verifyReceipt(r, TX, { publicClient: net(r) })).match, true);
});

test("a changed receipt is NO MATCH", async () => {
  const r = await signedReceipt();
  r.reason = "edited later";
  const v = await verifyReceipt(r, TX, { publicClient: net(r) });
  assert.equal(v.match, false);
  assert.match(v.problems[0], /was changed/);
});

test("a changed verdict is NO MATCH even if the hash is recomputed", async () => {
  const r = await signedReceipt();
  const swapped = { ...r, verdict: "REJECT" };
  swapped.receiptHash = receiptHash(swapped);
  const v = await verifyReceipt(swapped, TX, { publicClient: net(r) });
  assert.equal(v.match, false);
});

test("wrong transaction facts are NO MATCH", async () => {
  const r = await signedReceipt();
  for (const bad of [{ jobId: 8n }, { to: other.address }, { from: other.address }, { fn: "reject" }, { status: "reverted" }, { reason: "0x" + "00".repeat(32) }]) {
    assert.equal((await verifyReceipt(r, TX, { publicClient: net(r, bad) })).match, false, JSON.stringify(bad, (k, v) => (typeof v === "bigint" ? String(v) : v)));
  }
});

test("a signature by someone other than the judge is NO MATCH", async () => {
  const r = await signedReceipt("COMPLETE", other);
  const v = await verifyReceipt(r, TX, { publicClient: net(r) });
  assert.equal(v.match, false);
  assert.match(v.problems.join(" "), /signature is from/);
});

test("an unsigned receipt still matches on hash and transaction, and says unsigned", async () => {
  const r = await signedReceipt();
  delete r.receiptSignature;
  const v = await verifyReceipt(r, TX, { publicClient: net(r) });
  assert.equal(v.match, true);
  assert.match(v.notes.join(" "), /unsigned/);
});

test("a HOLD receipt never matches a transaction", async () => {
  const r = await signedReceipt("HOLD");
  assert.equal((await verifyReceipt(r, TX, { publicClient: net(r, { fn: "complete" }) })).match, false);
});

test("transaction hash is read from a link or bare", () => {
  assert.equal(txHashFrom(`https://sepolia.basescan.org/tx/${TX}`), TX);
  assert.equal(txHashFrom("nonsense"), null);
});
