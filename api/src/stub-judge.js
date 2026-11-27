// STUB JUDGE. Not the real Acceptor judge.
// Stands in for agent/src/judge.js (built on another branch) so the HTTP
// and MCP surfaces can run and be tested now. Same exported shape as the
// real module. It does no AI reading and buys no Telegraph checks: it splits
// the delivered text into sentences, hands each to any checker that says it
// can check it, and decides from those answers alone.

export const IS_STUB = true;

function textOf(value) {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return JSON.stringify(value);
}

function splitClaims(deliverable) {
  return textOf(deliverable)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .slice(0, 50)
    .map((text) => ({ text, required: true }));
}

export async function judgeJob({ jobId, rail, order, deliverable }, { checkers = [] } = {}) {
  const claims = splitClaims(deliverable);
  let costUsd = 0;

  for (const claim of claims) {
    claim.checks = [];
    for (const checker of checkers) {
      let can = false;
      try { can = Boolean(checker.canCheck(claim)); } catch { can = false; }
      if (!can) continue;
      try {
        const result = await checker.check(claim);
        claim.checks.push(result);
        costUsd += Number(result.priceUsd) || 0;
      } catch (err) {
        claim.checks.push({
          source: checker.name, intent: null, priceUsd: 0,
          answer: `check failed: ${err.message}`, supports: null, receipt: null,
        });
      }
    }
  }

  const checked = claims.filter((c) => c.checks.some((k) => k.supports !== null));
  const refuted = claims.find((c) => c.required && c.checks.some((k) => k.supports === false));
  let verdict;
  let reason;
  if (refuted) {
    verdict = 'REJECT';
    reason = `A required claim was contradicted by a check: "${refuted.text}"`;
  } else if (checked.length === 0) {
    verdict = 'HOLD';
    reason = 'No claim in the delivered work could be checked, so there is not enough evidence to pay.';
  } else if (checked.length < claims.filter((c) => c.required).length) {
    verdict = 'HOLD';
    reason = `${checked.length} of ${claims.length} claims were checked and all held up, but the rest could not be checked.`;
  } else {
    verdict = 'COMPLETE';
    reason = `All ${checked.length} claims were checked and held up.`;
  }

  return { verdict, reason: `[stub judge] ${reason}`, claims, costUsd };
}

// Stub Telegraph checker: there are no Telegraph keys yet, so it never
// claims it can check anything. The real one lives in agent/src/judge.js.
export function telegraphChecker() {
  return {
    name: 'telegraph (stub, not connected)',
    canCheck: () => false,
    async check() { throw new Error('Telegraph is not connected in the stub judge'); },
  };
}
