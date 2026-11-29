// The verdict rule. Never a silent pass:
//   REJECT   if any required claim is contradicted (its checks agree it is false)
//            or was never delivered (an appeal cannot add work, so waiting
//            would only delay the buyer's refund)
//   HOLD     if any required claim has no usable evidence, its checks disagree,
//            or the only answer was partial
//   COMPLETE only if every required claim is supported
// A job with no required claims at all is HOLD, not COMPLETE.

// A check can also say partial (the node answered only part of the question)
// or conflict (two miners inside one ask gave different values). Both stop a
// claim from being settled either way, so the job is held.
export function claimStatus(claim) {
  if (claim.missing) return "missing";
  const checks = claim.checks || [];
  if (checks.some((c) => c.conflict)) return "disputed";
  const votes = checks.map((c) => c.supports).filter((s) => s === true || s === false);
  const yes = votes.filter((v) => v).length;
  const no = votes.length - yes;
  if (yes > 0 && no > 0) return "disputed";
  // A partial answer cannot settle a claim, but a complete one from a second
  // source can: only complete answers count as votes once one exists.
  const whole = checks.filter((c) => !c.partial && (c.supports === true || c.supports === false));
  if (checks.some((c) => c.partial) && whole.length === 0) return "partial";
  if (no > 0) return "contradicted";
  if (yes > 0) return "supported";
  return "unchecked";
}

const WHY = {
  contradicted: "the checks say it is false",
  disputed: "two checks disagree",
  partial: "Telegraph answered only part of it",
  missing: "the seller did not deliver it",
  unchecked: "no check could confirm or deny it",
};

// An unchecked claim says why when a check left a note (e.g. "the registry
// answered for a different company").
function whyOpen(row) {
  if (row.status === "unchecked") {
    const note = (row.claim.checks || []).map((c) => c.receipt?.matchNote || c.receipt?.note).find(Boolean);
    if (note) return `no check could confirm or deny it: ${note.replace(/\.$/, "")}`;
  }
  return WHY[row.status];
}

export function decide(claims) {
  const required = claims.filter((c) => c.required);
  const rows = required.map((c) => ({ claim: c, status: claimStatus(c) }));
  const short = (c) => (c.text.length > 90 ? `${c.text.slice(0, 87)}...` : c.text);

  const failed = rows.filter((r) => r.status === "contradicted" || r.status === "missing");
  if (failed.length > 0) {
    return {
      verdict: "REJECT",
      reason: `Rejected: ${failed.length} required claim(s) failed. ${failed
        .map((r) => `"${short(r.claim)}" (${WHY[r.status]})`)
        .join("; ")}`,
    };
  }
  if (required.length === 0) {
    return { verdict: "HOLD", reason: "Held: the work had no required claims to check, so it cannot pass." };
  }
  const open = rows.filter((r) => r.status !== "supported");
  if (open.length > 0) {
    return {
      verdict: "HOLD",
      reason: `Held: ${open.length} required claim(s) not settled. ${open
        .map((r) => `"${short(r.claim)}" (${whyOpen(r)})`)
        .join("; ")}`,
    };
  }
  return { verdict: "COMPLETE", reason: `Complete: all ${required.length} required claim(s) checked and supported.` };
}
