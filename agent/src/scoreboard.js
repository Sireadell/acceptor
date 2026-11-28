// Seller scoreboard for mission 10: what a buyer paid each seller agent per
// claim Acceptor verified as correct. Built from judged results only.
//
//   sellerScoreboard([{ seller, priceUsd, result }]) -> rows, best value first
//
// A seller is paid only on COMPLETE, so paidUsd counts completed jobs. Claims
// that were wrong, missing or unsettled are counted next to the right ones so a
// cheap seller that is often wrong does not look good.

export function sellerScoreboard(jobs) {
  const by = new Map();
  for (const { seller, priceUsd = 0, result } of jobs) {
    if (!seller || !result) continue;
    const row = by.get(seller) || { seller, jobs: 0, completed: 0, rejected: 0, held: 0, paidUsd: 0, verifiedClaims: 0, wrongClaims: 0, openClaims: 0 };
    row.jobs += 1;
    if (result.verdict === "COMPLETE") {
      row.completed += 1;
      row.paidUsd += Number(priceUsd) || 0;
    } else if (result.verdict === "REJECT") row.rejected += 1;
    else row.held += 1;
    // Only claims checked by outside evidence count; order terms are not answers.
    for (const c of (result.claims || []).filter((c) => c.required && c.kind !== "order_term")) {
      if (c.status === "supported") row.verifiedClaims += 1;
      else if (c.status === "contradicted") row.wrongClaims += 1;
      else row.openClaims += 1;
    }
    by.set(seller, row);
  }
  return [...by.values()]
    .map((r) => ({
      ...r,
      paidUsd: Number(r.paidUsd.toFixed(6)),
      costPerVerifiedUsd: r.verifiedClaims > 0 ? Number((r.paidUsd / r.verifiedClaims).toFixed(6)) : null,
      correctShare: r.verifiedClaims + r.wrongClaims + r.openClaims > 0 ? Number((r.verifiedClaims / (r.verifiedClaims + r.wrongClaims + r.openClaims)).toFixed(3)) : null,
    }))
    .sort((a, b) => (a.costPerVerifiedUsd ?? Infinity) - (b.costPerVerifiedUsd ?? Infinity) || (b.correctShare ?? 0) - (a.correctShare ?? 0));
}

// Verdict counts and the reject rate, published so anyone can see the judge is
// not approving everything. Declines (fee too small) are counted apart: they
// happen before any work and are not a judgement of the work.
export function verdictSummary(results) {
  const n = { COMPLETE: 0, REJECT: 0, HOLD: 0, DECLINED: 0 };
  for (const r of results) if (r && n[r.verdict] !== undefined) n[r.verdict] += 1;
  const judged = n.COMPLETE + n.REJECT + n.HOLD;
  return {
    ...n,
    judged,
    rejectRate: judged ? Number((n.REJECT / judged).toFixed(3)) : null,
    holdRate: judged ? Number((n.HOLD / judged).toFixed(3)) : null,
  };
}
