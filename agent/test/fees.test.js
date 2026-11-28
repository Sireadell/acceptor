import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FEE_MODELS, feeCheck, feeUsd, minimumBudgetUsd, priceTable, verdictCostUsd } from "../src/fees.js";
import { declineIfTooSmall, feeModelFor } from "../src/settle.js";

const COST = 0.106;

test("5% pays only on approve; flat pays the same either way", () => {
  assert.equal(feeUsd(10, FEE_MODELS.percent, { approved: true }), 0.5);
  assert.equal(feeUsd(10, FEE_MODELS.percent, { approved: false }), 0);
  assert.equal(feeUsd(10, FEE_MODELS.flat, { approved: true }), feeUsd(10, FEE_MODELS.flat, { approved: false }));
});

test("break-even at 5% is about $2", () => {
  assert.equal(minimumBudgetUsd(FEE_MODELS.percent, 0.1), 2);
  assert.equal(minimumBudgetUsd(FEE_MODELS.percent, COST), 2.12);
  assert.equal(verdictCostUsd({ claims: 4, checksPerClaim: 2, modelUsd: 0.02 }, 0.01), 0.1);
});

test("a $0.01 job is declined as fee too small, with the numbers in the reason", () => {
  const r = feeCheck({ budgetUsd: 0.01, model: FEE_MODELS.percent, cost: COST });
  assert.equal(r.ok, false);
  assert.equal(r.code, "FEE_TOO_SMALL");
  assert.equal(r.feeUsd, 0.0005);
  assert.match(r.reason, /fee too small/);
  assert.match(r.reason, /\$2\.12/);
});

test("a flat fee that does not cover the cost declines every job", () => {
  const cheap = { ...FEE_MODELS.flat, flatUsd: 0.05 };
  assert.equal(feeCheck({ budgetUsd: 100, model: cheap, cost: COST }).ok, false);
});

test("price table rows for $1, $2, $10, $100", () => {
  const rows = priceTable([1, 2, 10, 100], COST);
  assert.deepEqual(rows.map((r) => r.percentJudged), [false, false, true, true]);
  assert.deepEqual(rows.map((r) => r.flatJudged), [true, true, true, true]);
  assert.ok(rows.every((r) => r.percentRejectUsd === 0));
});

test("fee model: our contract with the flat hook is flat, everything else 5%", () => {
  const hook = "0x00000000000000000000000000000000000000aa";
  assert.equal(feeModelFor("own", { hook }, hook).name, "flat");
  assert.equal(feeModelFor("own", { hook: "0x0000000000000000000000000000000000000000" }, hook).name, "percent");
  assert.equal(feeModelFor("virtuals", { hook }, hook).name, "percent");
});

// A fake chain: one job, read by getJob, and a judge that records what it sends.
function fakeChain({ budget, status = 1 }) {
  const sent = [];
  const publicClient = {
    getChainId: async () => 84532,
    readContract: async () => ({
      client: "0x00000000000000000000000000000000000000c1",
      status,
      provider: "0x00000000000000000000000000000000000000a1",
      expiredAt: 2000000000,
      evaluator: "0x00000000000000000000000000000000000000e1",
      hook: "0x0000000000000000000000000000000000000000",
      budget: BigInt(budget),
      description: "{}",
    }),
    waitForTransactionReceipt: async () => ({ blockNumber: 7n, status: "success" }),
  };
  const walletClient = { writeContract: async (call) => (sent.push(call), "0xdec1") };
  return { publicClient, walletClient, sent };
}

test("decline: a funded $0.01 job is rejected before work and the receipt says why", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acceptor-fee-"));
  const { publicClient, walletClient, sent } = fakeChain({ budget: 10_000 });
  const out = await declineIfTooSmall({ rail: "virtuals", cfg: { address: "0x0b93", getJobAbi: [] }, jobId: 9, publicClient, walletClient }, { dir });
  assert.equal(out.receipt.verdict, "DECLINED");
  assert.equal(out.receipt.fee.code, "FEE_TOO_SMALL");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].functionName, "reject");
  assert.equal(sent[0].args[1], out.receipt.receiptHash);
  assert.equal(JSON.parse(readFileSync(out.path, "utf8")).settlement.state, "settled");
});

test("decline: a $10 job is judged normally, nothing sent", async () => {
  const { publicClient, walletClient, sent } = fakeChain({ budget: 10_000_000 });
  const out = await declineIfTooSmall({ rail: "virtuals", cfg: { address: "0x0b93", getJobAbi: [] }, jobId: 10, publicClient, walletClient }, { dir: mkdtempSync(join(tmpdir(), "acceptor-fee-")) });
  assert.equal(out, null);
  assert.equal(sent.length, 0);
});

test("decline: a submitted job is never declined, the seller already worked", async () => {
  const { publicClient, walletClient, sent } = fakeChain({ budget: 10_000, status: 2 });
  const out = await declineIfTooSmall({ rail: "virtuals", cfg: { address: "0x0b93", getJobAbi: [] }, jobId: 11, publicClient, walletClient }, { dir: mkdtempSync(join(tmpdir(), "acceptor-fee-")) });
  assert.equal(out, null);
  assert.equal(sent.length, 0);
});
