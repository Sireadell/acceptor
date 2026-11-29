// Claim kinds that outside checkers can sign up for. A claim from the judge
// may carry its own `kind`; if not, we spot the kind from the text.
const TX_HASH = /0x[0-9a-fA-F]{64}\b/;

export const KINDS = {
  'tx-status': {
    about: 'A claim that names a transaction hash and says it went through (or failed).',
    detect: (text) => TX_HASH.test(text),
  },
  'tx-settled': {
    about: 'The same claim, for a second source that reads the transaction on its own node.',
    detect: (text) => TX_HASH.test(text),
  },
};

// A claim keeps the kind the splitter gave it, and the kinds we can spot from its
// text are added: a plain "fact" that names a transaction hash can still be
// checked against the chain.
export function kindsOf(claim) {
  const text = String(claim?.text ?? '');
  const spotted = Object.entries(KINDS).filter(([, k]) => k.detect(text)).map(([name]) => name);
  return [...new Set([...(claim && typeof claim.kind === 'string' ? [claim.kind] : []), ...spotted])];
}

export function txHashIn(text) {
  const m = String(text).match(TX_HASH);
  return m ? m[0].toLowerCase() : null;
}

// Does the claim say the transaction failed, rather than went through?
export function claimsFailure(text) {
  return /\b(fail|failed|fails|reverted|revert|did not go through|unsuccessful)\b/i.test(String(text));
}
