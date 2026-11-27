// The verdict rule. Never a silent pass:
//   REJECT   if any required claim is contradicted (its checks agree it is false)
//   HOLD     if any required claim has no usable evidence, or its checks disagree
//   COMPLETE only if every required claim is supported
// A job with no required claims at all is HOLD, not COMPLETE.

export function claimStatus(claim) {
  if (claim.missing) return "missing";
  const votes = (claim.checks || []).map((c) => c.supports).filter((s) => s === true || s === false);
  const yes = votes.filter((v) => v).length;
  const no = votes.length - yes;
  if (yes > 0 && no > 0) return "disputed";
  if (no > 0) return "contradicted";
  if (yes > 0) return "supported";
  return "unchecked";
}

const WHY = {
  contradicted: "the checks say it is false",
  disputed: "two checks disagree",
  missing: "the seller did not deliver it",
  unchecked: "no check could confirm or deny it",
};

export function decide(claims) {
  const required = claims.filter((c) => c.required);
  const rows = required.map((c) => ({ claim: c, status: claimStatus(c) }));
  const short = (c) => (c.text.length > 90 ? `${c.text.slice(0, 87)}...` : c.text);

  const contradicted = rows.filter((r) => r.status === "contradicted");
  if (contradicted.length > 0) {
    return {
      verdict: "REJECT",
      reason: `Rejected: ${contradicted.length} required claim(s) failed. ${contradicted
        .map((r) => `"${short(r.claim)}" (${WHY.contradicted})`)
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
        .map((r) => `"${short(r.claim)}" (${WHY[r.status]})`)
        .join("; ")}`,
    };
  }
  return { verdict: "COMPLETE", reason: `Complete: all ${required.length} required claim(s) checked and supported.` };
}
