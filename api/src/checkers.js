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

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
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

export const ADAPTERS = { 'evm-tx-receipt': evmTxReceipt, 'http-json': httpJson };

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
