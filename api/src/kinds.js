// Claim kinds that outside checkers can sign up for. A claim from the judge
// may carry its own `kind`; if not, we spot the kind from the text.
const TX_HASH = /0x[0-9a-fA-F]{64}\b/;

export const KINDS = {
  'tx-status': {
    about: 'A claim that names a transaction hash and says it went through (or failed).',
    detect: (text) => TX_HASH.test(text),
  },
};

export function kindsOf(claim) {
  if (claim && typeof claim.kind === 'string') return [claim.kind];
  const text = String(claim?.text ?? '');
  return Object.entries(KINDS).filter(([, k]) => k.detect(text)).map(([name]) => name);
}

export function txHashIn(text) {
  const m = String(text).match(TX_HASH);
  return m ? m[0].toLowerCase() : null;
}

// Does the claim say the transaction failed, rather than went through?
export function claimsFailure(text) {
  return /\b(fail|failed|fails|reverted|revert|did not go through|unsuccessful)\b/i.test(String(text));
}
