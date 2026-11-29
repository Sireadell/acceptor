// Outside checks (way C). Each entry in checkers.json names a service,
// the claim kinds it answers, and a disclosure line that is copied onto
// every receipt that used it. Outside checks are never Telegraph checks
// and never count as Telegraph spend.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { kindsOf, txHashIn, claimsFailure } from './kinds.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REGISTRY = path.resolve(here, '../checkers.json');
const TIMEOUT_MS = 8000;

async function postJson(url, body, timeoutMs = TIMEOUT_MS) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`);
  return res.json();
}

// Adapter: public EVM JSON-RPC, "did this transaction succeed?"
async function evmTxReceipt(entry, claim) {
  const txHash = txHashIn(claim.text);
  if (!txHash) return { supports: null, answer: 'No transaction hash in the claim.', receipt: null };
  const rpc = await postJson(entry.url, {
    jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [txHash],
  });
  if (rpc.error) throw new Error(`RPC error: ${rpc.error.message ?? 'unknown'}`);
  const r = rpc.result;
  const receipt = {
    rpc: entry.url, method: 'eth_getTransactionReceipt', txHash,
    network: entry.network ?? null, fetchedAt: new Date().toISOString(),
    found: Boolean(r),
    blockNumber: r ? parseInt(r.blockNumber, 16) : null,
    status: r ? r.status : null,
  };
  if (!r) {
    return {
      supports: null,
      answer: `Transaction ${txHash} was not found on ${entry.network ?? 'this network'}, so the claim could not be settled.`,
      receipt,
    };
  }
  const succeeded = r.status === '0x1';
  const wantsFailure = claimsFailure(claim.text);
  return {
    supports: wantsFailure ? !succeeded : succeeded,
    answer: `Transaction ${succeeded ? 'succeeded' : 'failed'} in block ${receipt.blockNumber} on ${entry.network ?? 'this network'}.`,
    receipt,
  };
}

// Adapter: any HTTP service that takes { claim } and answers { supports, answer, receipt }.
async function httpJson(entry, claim) {
  const body = await postJson(entry.url, { claim: { text: claim.text, kinds: kindsOf(claim) } });
  const supports = body.supports === true ? true : body.supports === false ? false : null;
  return {
    supports,
    answer: typeof body.answer === 'string' ? body.answer.slice(0, 2000) : 'No answer text given.',
    receipt: body.receipt ?? null,
  };
}

// Adapter: Truvian's preflight desks (https://truvian.xyz/docs/api), one endpoint,
// `mode` picks the desk. Two claim kinds:
//   wallet-holds  expected { chain, wallet, token, claimed }   desk "holdings"
//   token-safety  expected { chain, token, pool, tradeUsd? }   desk "trade"
// Truvian's answers: VERIFIED and HOLD mean no finding against the claim, REJECT
// means a blocking finding, REVIEW means they could not settle it. Only the first
// two can support a claim. Anything else, and any failure, timeout, spent daily
// allowance or unreadable reply, is "not checked" (supports null), never a pass.
//
// Their free allowance is 5 runs a day per IP address and 3 a minute. We read
// the allowance first (GET /api/stats, free) and do not call when it is spent,
// so this plug-in never reaches their paid (x402) route.
const TRUVIAN_MINUTE = [];
export const TRUVIAN_BURST_PER_MIN = 3;
export function resetTruvianLimiter() {
  TRUVIAN_MINUTE.length = 0;
}

function truvianBody(kind, e) {
  if (kind === 'wallet-holds') {
    if (!e.chain || !e.wallet || !e.token || e.claimed === undefined) return null;
    return { mode: 'holdings', chain: e.chain, wallet: e.wallet, holdings: [{ token: e.token, claimed: String(e.claimed), ...(e.pool ? { pool: e.pool } : {}) }] };
  }
  if (kind === 'token-safety') {
    if (!e.chain || !e.token || !e.pool) return null;
    return { mode: 'trade', chain: e.chain, token: e.token, pool: e.pool, ...(e.tradeUsd ? { tradeUsd: e.tradeUsd } : {}) };
  }
  return null;
}

async function truvianPreflight(entry, claim) {
  const kind = kindsOf(claim).find((k) => entry.handles.includes(k));
  const base = new URL(entry.url).origin;
  const notChecked = (why, extra = {}) => ({
    supports: null,
    answer: `Not checked: ${why}`,
    receipt: { service: base, kind, fetchedAt: new Date().toISOString(), notChecked: true, why, ...extra },
  });
  const body = truvianBody(kind, claim.expected || {});
  if (!body) return notChecked('the claim does not carry the fields this check needs');

  const now = Date.now();
  const blocked = await allowanceOk(base, now);
  if (blocked) return notChecked(blocked);

  let out;
  try {
    TRUVIAN_MINUTE.push(now);
    out = await postJson(entry.url, body, entry.timeoutMs || 60_000);
  } catch (err) {
    return notChecked(`the service did not answer (${err.message})`);
  }
  const memo = out?.memo;
  const decision = String(memo?.decision ?? '').toUpperCase();
  if (out?.type !== 'memo' || !decision) return notChecked('the reply was not a decision memo');
  const signed = await memoSigned(base, out);
  if (!signed.ok) return notChecked('the memo signature did not check out', { memoId: out.id ?? null });
  const supports = decision === 'VERIFIED' || decision === 'HOLD' ? true : decision === 'REJECT' ? false : null;
  const meaning = supports === true ? 'no finding against the claim' : supports === false ? 'a blocking finding against the claim' : 'they could not settle it (REVIEW)';
  return {
    supports,
    answer: `Truvian ${body.mode} desk decided ${decision}: ${meaning}.`,
    receipt: {
      service: base, kind, mode: body.mode, decision, request: body,
      memoId: out.id ?? null, sha256: out.sha256 ?? null, signer: out.signer ?? null, signature: out.signature ?? null, signatureChecked: true, memoUrl: out.url ?? null,
      fetchedAt: new Date().toISOString(),
    },
  };
}


// Every Shield memo is signed. We ask their free verify route to recover the
// signer from the memo and signature; a memo that does not check out is not used.
async function memoSigned(base, out) {
  try {
    const v = await postJson(`${base}/api/memo/verify`, { memo: out.memo, signature: out.signature });
    return { ok: v?.signedByThisShield === true, recoveredSigner: v?.recoveredSigner ?? null };
  } catch (err) {
    return { ok: false, recoveredSigner: null, error: err.message };
  }
}

// Their free allowance (5 runs a day per address, 3 a minute), read before every run.
async function allowanceOk(base, now) {
  while (TRUVIAN_MINUTE.length && now - TRUVIAN_MINUTE[0] > 60_000) TRUVIAN_MINUTE.shift();
  if (TRUVIAN_MINUTE.length >= TRUVIAN_BURST_PER_MIN) return 'their limit of 3 runs a minute would be passed';
  try {
    const statsRes = await fetch(`${base}/api/stats`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const stats = statsRes.ok ? await statsRes.json() : null;
    const left = stats?.you?.checksLeftToday;
    if (typeof left !== 'number') return 'their free allowance could not be read';
    if (left <= 0) return 'their free allowance for today (5 runs per address) is used up';
  } catch (err) {
    return `their free allowance could not be read (${err.message})`;
  }
  return null;
}

// Adapter: Truvian's due diligence (POST /api/diligence).
//   counterparty-diligence  expected { entity, jurisdiction, recommendation?, wallets?, purpose? }
// Their answer is memo.recommendation: PROCEED, REVIEW or DECLINE. REVIEW means a
// person has to look, so it is "not checked". When the seller reported a
// recommendation, an equal one supports the claim and a different one does not.
async function truvianDiligence(entry, claim) {
  const base = new URL(entry.url).origin;
  const kind = 'counterparty-diligence';
  const notChecked = (why, extra = {}) => ({
    supports: null,
    answer: `Not checked: ${why}`,
    receipt: { service: base, kind, fetchedAt: new Date().toISOString(), notChecked: true, why, ...extra },
  });
  const e = claim.expected || {};
  if (!e.entity || !e.jurisdiction) return notChecked('the claim does not carry the company name and jurisdiction this check needs');
  const body = { entity: e.entity, jurisdiction: e.jurisdiction, ...(Array.isArray(e.wallets) && e.wallets.length ? { wallets: e.wallets.slice(0, 3) } : {}), ...(e.purpose ? { purpose: e.purpose } : {}) };
  const now = Date.now();
  const blocked = await allowanceOk(base, now);
  if (blocked) return notChecked(blocked);
  let out;
  try {
    TRUVIAN_MINUTE.push(now);
    out = await postJson(entry.url, body, entry.timeoutMs || 120_000);
  } catch (err) {
    return notChecked(`the service did not answer (${err.message})`);
  }
  const rec = String(out?.memo?.recommendation ?? '').toUpperCase();
  if (!out?.memo || !['PROCEED', 'REVIEW', 'DECLINE'].includes(rec)) return notChecked('the reply was not a recommendation memo');
  const signed = await memoSigned(base, out);
  if (!signed.ok) return notChecked('the memo signature did not check out', { memoId: out.id ?? null });
  const wanted = typeof e.recommendation === 'string' ? e.recommendation.toUpperCase() : null;
  const supports = rec === 'REVIEW' ? null : wanted ? rec === wanted : rec === 'PROCEED';
  const meaning = rec === 'REVIEW' ? 'a person has to look, so it is not settled' : wanted ? (rec === wanted ? 'the same as the delivered work' : `different from the delivered ${wanted}`) : rec === 'PROCEED' ? 'no reason to decline' : 'a reason to decline';
  return {
    supports,
    answer: `Truvian due diligence recommends ${rec}: ${meaning}.`,
    receipt: {
      service: base, kind, request: body, recommendation: rec,
      memoId: out.id ?? null, sha256: out.sha256 ?? null, signer: out.signer ?? null, signature: out.signature ?? null,
      signatureChecked: true, memoUrl: out.url ? `${base}${out.url}` : null, fetchedAt: new Date().toISOString(),
    },
  };
}

// Adapter: Truvian's miner, "did this transfer settle?" (GET /transfer, no limit).
//   tx-settled  the claim text carries the transaction hash; expected.chain is optional
// settled true means it went through, false that it failed. Not found, an unknown
// chain or any error is "not checked".
async function truvianTransfer(entry, claim) {
  const kind = 'tx-settled';
  const base = new URL(entry.url).origin;
  const notChecked = (why, extra = {}) => ({
    supports: null,
    answer: `Not checked: ${why}`,
    receipt: { service: base, kind, fetchedAt: new Date().toISOString(), notChecked: true, why, ...extra },
  });
  const txHash = txHashIn(claim.text);
  if (!txHash) return notChecked('no transaction hash in the claim');
  const url = new URL(entry.url);
  url.searchParams.set('tx_hash', txHash);
  if (claim.expected?.chain) url.searchParams.set('chain', String(claim.expected.chain));
  let out;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(entry.timeoutMs || 30_000) });
    if (!res.ok) return notChecked(`the service answered HTTP ${res.status}`);
    out = await res.json();
  } catch (err) {
    return notChecked(`the service did not answer (${err.message})`);
  }
  if (typeof out?.settled !== 'boolean') return notChecked('the reply did not say whether the transfer settled');
  const wantsFailure = claimsFailure(claim.text);
  return {
    supports: wantsFailure ? !out.settled : out.settled,
    answer: String(out.answer ?? `Transfer ${out.status ?? 'status unknown'}.`).slice(0, 600),
    receipt: {
      service: base, kind, request: { tx_hash: txHash, ...(claim.expected?.chain ? { chain: claim.expected.chain } : {}) },
      status: out.status ?? null, settled: out.settled, chain: out.chain ?? null, blockNumber: out.block_number ?? null,
      confirmations: out.confirmations ?? null, from: out.from ?? null, to: out.to ?? null, fetchedAt: new Date().toISOString(),
    },
  };
}

export const ADAPTERS = { 'evm-tx-receipt': evmTxReceipt, 'http-json': httpJson, 'truvian-preflight': truvianPreflight, 'truvian-diligence': truvianDiligence, 'truvian-transfer': truvianTransfer };

function validateEntry(e, i) {
  const where = `checkers.json entry ${i + 1}`;
  if (!e || typeof e !== 'object') throw new Error(`${where} is not an object`);
  for (const f of ['name', 'url', 'disclosure', 'adapter']) {
    if (typeof e[f] !== 'string' || !e[f].trim()) throw new Error(`${where} needs a "${f}" text field`);
  }
  if (!Array.isArray(e.handles) || e.handles.length === 0) throw new Error(`${where} needs a "handles" list of claim kinds`);
  if (!ADAPTERS[e.adapter]) throw new Error(`${where} uses unknown adapter "${e.adapter}" (known: ${Object.keys(ADAPTERS).join(', ')})`);
  new URL(e.url);
}

export function loadRegistry(file = process.env.ACCEPTOR_CHECKERS ?? DEFAULT_REGISTRY) {
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  const list = Array.isArray(parsed) ? parsed : parsed.checkers;
  if (!Array.isArray(list)) throw new Error('checkers.json must hold a "checkers" list');
  list.forEach(validateEntry);
  return list.filter((e) => e.enabled !== false);
}

// Turn a registry entry into a checker the judge can call.
export function makeChecker(entry) {
  const adapter = ADAPTERS[entry.adapter];
  return {
    name: entry.name,
    outside: true,
    disclosure: entry.disclosure,
    canCheck: (claim) => kindsOf(claim).some((k) => entry.handles.includes(k)),
    async check(claim) {
      const kind = kindsOf(claim).find((k) => entry.handles.includes(k));
      const out = await adapter(entry, claim);
      return {
        source: entry.name,
        intent: kind,
        priceUsd: Number(entry.priceUsd) || 0,
        answer: out.answer,
        supports: out.supports,
        receipt: out.receipt,
        outside: true,
        disclosure: entry.disclosure,
      };
    },
  };
}

export function describe(entry) {
  return {
    name: entry.name, adapter: entry.adapter, url: entry.url, handles: entry.handles,
    network: entry.network ?? null, priceUsd: Number(entry.priceUsd) || 0, disclosure: entry.disclosure,
  };
}
