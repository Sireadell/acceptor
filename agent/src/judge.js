// Acceptor judge core.
//
//   judgeJob({ jobId, rail, order, deliverable }, { checkers })
//     -> { verdict, reason, claims, costUsd, ...extra receipt fields }
//
// A checker is { name, canCheck(claim) -> bool, async check(claim) -> check }.
// The built-in telegraphChecker() is always included, so outside checkers
// (from the plug-in registry) add evidence, they never replace Telegraph.

import { splitClaims } from "./claims.js";
import { decide, claimStatus } from "./verdict.js";
import { telegraphChecker } from "./telegraph-checker.js";

export { telegraphChecker } from "./telegraph-checker.js";
export { decide, claimStatus } from "./verdict.js";
export { splitClaims } from "./claims.js";

function normaliseCheck(name, c) {
  return {
    source: c?.source || name,
    intent: c?.intent ?? null,
    priceUsd: typeof c?.priceUsd === "number" ? c.priceUsd : 0,
    answer: c?.answer ?? null,
    supports: c?.supports === true || c?.supports === false ? c.supports : null,
    receipt: c?.receipt ?? null,
    ...(c?.partial ? { partial: true } : {}),
    ...(c?.conflict ? { conflict: true } : {}),
    ...(c?.ownMiner ? { ownMiner: true } : {}),
  };
}

// Terms of the order itself (for example "price at or under the cap") are
// settled from the order and the work alone: no purchase, no cost.
export const orderTermsChecker = {
  name: "order-terms",
  canCheck: (claim) => claim.kind === "order_term" && typeof claim.expected?.ok === "boolean",
  check: async (claim) => ({
    source: "order-terms",
    priceUsd: 0,
    supports: claim.expected.ok,
    receipt: { mode: "local", note: "Checked against the order's own terms, no outside call." },
  }),
};

// Claims worth a second source: nothing settled them, or the answer was partial.
// A disputed claim already has two answers that disagree, so it stays held.
const SECOND_SOURCE_FOR = new Set(["unchecked", "partial"]);

export async function judgeJob({ jobId, rail, order, deliverable }, { checkers = [], telegraph, splitter, secondSource } = {}) {
  const startedAt = new Date().toISOString();
  const builtIn = [orderTermsChecker, ...(telegraph === false ? [] : [telegraph || telegraphChecker()])];
  const all = [...builtIn, ...checkers.filter((c) => c && c !== telegraph)];

  const split = await splitClaims(order ?? {}, deliverable, splitter ? { splitter } : {});

  const claims = [];
  for (const claim of split.claims) {
    const checks = [];
    if (!claim.missing) {
      for (const checker of all) {
        let can = false;
        try {
          can = Boolean(checker.canCheck(claim));
        } catch {
          can = false;
        }
        if (!can) continue;
        try {
          checks.push(normaliseCheck(checker.name, await checker.check(claim)));
        } catch (err) {
          checks.push(
            normaliseCheck(checker.name, { supports: null, receipt: { error: "CHECKER_FAILED", note: err.message } })
          );
        }
      }
    }
    const out = { ...claim, checks };
    out.status = claimStatus(out);
    claims.push(out);
  }

  // Second source, before any hold: a required claim the first answers left
  // unsettled is asked once more, of the best miner not yet asked.
  if (secondSource !== false) {
    for (const out of claims) {
      if (!out.required || out.missing || !SECOND_SOURCE_FOR.has(out.status)) continue;
      const exclude = out.checks.flatMap((c) => [c.receipt?.minerName, c.receipt?.minerId, c.receipt?.secondSource?.slug]).filter(Boolean);
      for (const checker of all) {
        if (typeof checker.recheck !== "function") continue;
        let can = false;
        try {
          can = Boolean(checker.canCheck(out));
        } catch {
          can = false;
        }
        if (!can) continue;
        let second;
        try {
          second = await checker.recheck(out, { exclude });
        } catch (err) {
          second = { supports: null, receipt: { error: "CHECKER_FAILED", note: err.message } };
        }
        if (!second) continue;
        out.checks.push({ ...normaliseCheck(checker.name, second), secondSource: true });
        out.secondSourceAsked = true;
      }
      out.status = claimStatus(out);
    }
  }

  const { verdict, reason } = decide(claims);
  const costUsd = Number(claims.flatMap((c) => c.checks).reduce((s, c) => s + c.priceUsd, 0).toFixed(6));
  const spentUsd = Number(
    claims
      .flatMap((c) => c.checks)
      .filter((c) => c.receipt?.mode !== "recorded")
      .reduce((s, c) => s + c.priceUsd, 0)
      .toFixed(6)
  );
  // The account balance after the last live ask, next to what the receipts add
  // up to. Numbers as the balance call gave them; a gap is shown, not explained.
  const lastAccount = claims.flatMap((c) => c.checks).map((c) => c.receipt?.accountAfter).filter(Boolean).pop() || null;
  const modes = new Set(
    claims
      .flatMap((c) => c.checks)
      .filter((c) => c.receipt?.mode !== "local")
      .map((c) => (c.receipt?.mode === "recorded" ? "recorded" : "live"))
  );
  const evidence = modes.size === 0 ? "none" : modes.size === 2 ? "mixed" : [...modes][0];

  return {
    jobId: jobId === undefined || jobId === null ? null : String(jobId),
    rail: rail ?? null,
    verdict,
    reason,
    claims,
    costUsd,
    spentUsd,
    evidence,
    ...(lastAccount
      ? { account: { ...lastAccount, receiptsTotalUsd: spentUsd, note: "Unbilled is the account total from its balance call, shown next to this job's receipts. A gap is not explained here." } }
      : {}),
    splitter: split.splitter,
    checkers: all.map((c) => c.name),
    order: order ?? null,
    deliverable: deliverable ?? null,
    judgedAt: startedAt,
  };
}
