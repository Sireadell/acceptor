#!/usr/bin/env node
// What a verdict costs Acceptor, what it earns, and the smallest job worth judging.
//
//   node src/fees.js            prints the price table
//
// Two ways the judge is paid:
//   percent  the job contract pays the evaluator a share of the budget, and only
//            on approve (Virtuals ACP: 5%, read on chain). Reject pays nothing.
//   flat     our job contract with FlatVerdictFeeHook: the buyer pays a flat fee
//            up front, and the judge gets it on approve and on reject alike.
//
// Cost per check comes from our own recorded Telegraph receipts: the larger of
// the receipt price and the account's unbilled total per ask, so a fee the
// receipts leave out is still counted.

import { readFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DEFAULT_FIXTURES } from "./telegraph-checker.js";

export const FEE_MODELS = {
  percent: { name: "percent", bp: 500, paidOnReject: false, label: "5% of the job, approve only (Virtuals ACP)" },
  flat: { name: "flat", flatUsd: 0.15, paidOnReject: true, label: "$0.15 per verdict, approve or reject (our contract)" },
};

// A verdict buys up to this many checks: about 4 claims, up to 2 checks each.
export const DEFAULT_SHAPE = { claims: 4, checksPerClaim: 2, modelUsd: 0.01 };

export function costPerCheckUsd(path = DEFAULT_FIXTURES) {
  if (!existsSync(path)) return { usd: 0.01, source: "list price, no receipts recorded" };
  const rows = JSON.parse(readFileSync(path, "utf8")).ledger || [];
  const base = rows.find((r) => r.event === "baseline");
  const asks = rows.filter((r) => r.event !== "baseline");
  if (!asks.length) return { usd: 0.01, source: "list price, no receipts recorded" };
  const receipts = asks.reduce((s, r) => s + (Number(r.receiptUsd) || 0), 0) / asks.length;
  const lastBilled = [...asks].reverse().find((r) => typeof r.unbilledUsd === "number");
  const billedAsks = lastBilled ? asks.indexOf(lastBilled) + 1 : 0;
  const billed = lastBilled ? (lastBilled.unbilledUsd - (base?.unbilledUsd ?? 0)) / billedAsks : 0;
  const usd = Number(Math.max(receipts, billed).toFixed(6));
  return { usd, source: `${asks.length} recorded asks: receipts ${receipts.toFixed(4)}, account billed ${billed.toFixed(4)} per ask` };
}

export function verdictCostUsd({ claims, checksPerClaim, modelUsd } = DEFAULT_SHAPE, perCheck = costPerCheckUsd().usd) {
  return Number((claims * checksPerClaim * perCheck + modelUsd).toFixed(6));
}

export function feeUsd(budgetUsd, model, { approved = true } = {}) {
  if (model.name === "flat") return model.flatUsd;
  return approved || model.paidOnReject ? Number(((budgetUsd * model.bp) / 10_000).toFixed(6)) : 0;
}

// Smallest budget where the judge's pay covers the worst-case verdict cost.
// For percent pay this is on approve; a reject still earns nothing.
export function minimumBudgetUsd(model, cost = verdictCostUsd()) {
  if (model.name === "flat") return model.flatUsd >= cost ? FLAT_MIN_BUDGET_USD : Infinity;
  return Math.ceil((cost * 10_000 * 100) / model.bp) / 100;
}

// Our contract also refuses jobs where the flat fee would be over 15% of the job.
export const FLAT_MIN_BUDGET_USD = 1;

// Decide before buying any check. ok=false means decline: on a funded job the
// judge rejects at once, before the seller works, so the buyer gets everything back.
export function feeCheck({ budgetUsd, model = FEE_MODELS.percent, cost = verdictCostUsd() }) {
  const min = minimumBudgetUsd(model, cost);
  const fee = feeUsd(budgetUsd, model);
  if (budgetUsd < min) {
    return {
      ok: false,
      code: "FEE_TOO_SMALL",
      feeUsd: fee,
      costUsd: cost,
      minimumBudgetUsd: min,
      reason: `Declined: fee too small. A $${budgetUsd} job pays the judge $${fee}, a verdict costs about $${cost}. Smallest job judged on this contract: $${min}.`,
    };
  }
  return { ok: true, feeUsd: fee, costUsd: cost, minimumBudgetUsd: min };
}

export function priceTable(sizes = [1, 2, 10, 100], cost = verdictCostUsd()) {
  return sizes.map((budgetUsd) => {
    const p = FEE_MODELS.percent;
    const f = FEE_MODELS.flat;
    return {
      budgetUsd,
      costUsd: cost,
      percentApproveUsd: feeUsd(budgetUsd, p, { approved: true }),
      percentRejectUsd: feeUsd(budgetUsd, p, { approved: false }),
      flatUsd: feeUsd(budgetUsd, f),
      percentJudged: feeCheck({ budgetUsd, model: p, cost }).ok,
      flatJudged: feeCheck({ budgetUsd, model: f, cost }).ok,
    };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const per = costPerCheckUsd();
  const cost = verdictCostUsd(DEFAULT_SHAPE, per.usd);
  console.log(`Cost per check: $${per.usd} (${per.source})`);
  console.log(`Cost per verdict: $${cost} (${DEFAULT_SHAPE.claims} claims x ${DEFAULT_SHAPE.checksPerClaim} checks + $${DEFAULT_SHAPE.modelUsd} model)`);
  console.log(`Smallest job judged: percent $${minimumBudgetUsd(FEE_MODELS.percent, cost)}, flat $${minimumBudgetUsd(FEE_MODELS.flat, cost)}\n`);
  console.log("| Job | Verdict cost | 5% fee if approved | 5% fee if rejected | Flat fee (either) | Judged at 5%? | Judged flat? |");
  console.log("|---|---|---|---|---|---|---|");
  for (const r of priceTable([1, 2, 10, 100], cost)) {
    const $ = (n) => `$${n.toFixed(4).replace(/0{1,2}$/, "")}`;
    console.log(`| $${r.budgetUsd} | ${$(r.costUsd)} | ${$(r.percentApproveUsd)} | ${$(r.percentRejectUsd)} | ${$(r.flatUsd)} | ${r.percentJudged ? "yes" : "no, fee too small"} | ${r.flatJudged ? "yes" : "no"} |`);
  }
}
