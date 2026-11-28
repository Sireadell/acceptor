// Talking to Telegraph through its official routes, as published in
// github.com/telegraphprotocol/telegraph-mcp (MIT): the Anjoman key route from
// skills/anjoman/scripts/anjoman.mjs and the escrow signature from src/pay.ts.
//
// Two modes, picked from the environment:
//   key     TELEGRAPH_API_KEY (an Anjoman key, anjoman_...). POST {backend}/engine/ask
//           with the key as a bearer token. The Anjoman account pays from its own
//           escrow balance. No wallet, no signing. An empty balance is refused and
//           nothing is charged.
//   wallet  TELEGRAPH_PAYER_KEY (a test wallet with a Telegraph escrow deposit on
//           Ethereum Sepolia, test USDC 0xcc194e1a843B658526D0D5C431f670028582Ae17).
//           POST {node}/engine/v1/ask with max_budget_usdc; the 402 challenge is
//           answered with a signed "escrow" X-PAYMENT header. The signature proves
//           the ask, it cannot move funds.
//
// Both are auto-routed: the node picks the top-ranked miner and asks the next
// ones for any part the first answer missed, within a budget ($0.26 by default),
// billed only for the miners whose answers are used. The reply's `fulfillment`
// says who answered each field. Acceptor never names a miner.

import { readFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BACKEND_URL = (process.env.TELEGRAPH_API_URL || "https://backend.telegraphprotocol.com").replace(/\/$/, "");
export const NODE_URL = (process.env.TELEGRAPH_URL || "https://devnode.telegraphprotocol.com").replace(/\/$/, "");
export const DEFAULT_BUDGET_UUSDC = Number(process.env.TELEGRAPH_MAX_BUDGET_USDC ?? 260000);
const TIMEOUT_MS = Number(process.env.TELEGRAPH_TIMEOUT_MS) || 120_000;

const HERE = dirname(fileURLToPath(import.meta.url));

export class EngineError extends Error {
  constructor(code, message, status = 502, details = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// Reads one named value from an env file without loading or printing anything
// else from it. Path: ACCEPTOR_ENV_FILE, else the repo's .env.
export function readEnvValue(name, path = process.env.ACCEPTOR_ENV_FILE || join(HERE, "..", "..", ".env")) {
  if (!existsSync(path)) return "";
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && m[1] === name) return m[2].replace(/^(['"])(.*)\1$/, "$2").trim();
  }
  return "";
}

export function apiKey() {
  return (process.env.TELEGRAPH_API_KEY || process.env.ANJOMAN_API_KEY || readEnvValue("TELEGRAPH_API_KEY") || "").trim();
}

export function payMode() {
  if (apiKey()) return "key";
  if ((process.env.TELEGRAPH_PAYER_KEY || "").trim()) return "wallet";
  return null;
}

async function readBody(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

function refusal(status, body, where) {
  const msg = (body && typeof body === "object" && (Array.isArray(body.message) ? body.message.join(", ") : body.message || body.error || body.reason)) || (typeof body === "string" ? body.slice(0, 300) : "");
  // The backend answers an empty balance with 400 "Insufficient escrow balance".
  const code =
    status === 401 ? "KEY_REJECTED" :
    status === 402 || /insufficient (escrow )?balance/i.test(msg) ? "BALANCE_TOO_LOW" :
    status === 403 ? "KEY_NOT_ALLOWED" :
    status === 422 ? "REQUEST_REFUSED" :
    status === 429 ? "RATE_LIMITED" : "ENGINE_HTTP_ERROR";
  return new EngineError(code, `${status} from ${where}: ${msg || "no message"}. Nothing was charged.`, status, body);
}

function withTimeout(timeoutMs) {
  return AbortSignal.timeout(timeoutMs);
}

// Key mode. Returns { body: <node reply>, receipt, mode }.
export async function askWithKey(query, { intent, params, fetchFn = fetch, key = apiKey(), timeoutMs = TIMEOUT_MS } = {}) {
  if (!key) throw new EngineError("PAYMENT_NOT_CONFIGURED", "TELEGRAPH_API_KEY is not set.", 503);
  let res;
  try {
    res = await fetchFn(`${BACKEND_URL}/engine/ask`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, ...(intent ? { intent } : {}), ...(intent && params ? { params } : {}) }),
      signal: withTimeout(timeoutMs),
    });
  } catch (err) {
    throw new EngineError(err.name === "TimeoutError" ? "ENGINE_TIMEOUT" : "ENGINE_NETWORK_ERROR", `Could not reach Telegraph: ${err.message}`);
  }
  const body = await readBody(res);
  if (!res.ok) throw refusal(res.status, body, "/engine/ask");
  const node = body && typeof body.result === "object" && body.result !== null ? body.result : { result: body?.result };
  return { body: node, receipt: body?.receipt ?? null, mode: "key" };
}

// The Anjoman account's balance (free, no ask). Shown next to receipt totals so
// any gap between what receipts say and what the account holds back is visible.
// We report the numbers as given and do not guess what a gap is.
export async function accountBalance({ fetchFn = fetch, key = apiKey() } = {}) {
  if (!key) return null;
  try {
    const res = await fetchFn(`${BACKEND_URL}/engine/escrow/balance`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: withTimeout(20_000),
    });
    if (!res.ok) return null;
    const b = await res.json();
    const n = (v) => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Number(v));
    return {
      at: new Date().toISOString(),
      escrowBalanceUsd: n(b.escrowBalance),
      effectiveBalanceUsd: n(b.effectiveBalance),
      unbilledUsd: n(b.unbilled),
    };
  } catch {
    return null;
  }
}

// Wallet escrow mode, after telegraph-mcp src/pay.ts.
function paymentRequired(res, body) {
  const header = res.headers.get("PAYMENT-REQUIRED") || res.headers.get("X-PAYMENT-REQUIRED");
  if (header) {
    try {
      return JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    } catch {
      /* fall back to the body */
    }
  }
  return body && typeof body === "object" ? body : null;
}

async function escrowHeader(account, req) {
  const template = String(req?.extra?.message || "");
  if (!template) throw new EngineError("PAYMENT_FAILED", "The escrow challenge has no message to sign.", 402);
  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: req.payTo,
    value: req.amount,
    validAfter: String(now - 10),
    validBefore: String(now + 60),
    nonce: "0x" + randomBytes(32).toString("hex"),
  };
  const message = template
    .replaceAll("{from}", authorization.from.toLowerCase())
    .replaceAll("{nonce}", authorization.nonce)
    .replaceAll("{validAfter}", authorization.validAfter)
    .replaceAll("{validBefore}", authorization.validBefore);
  const signature = await account.signMessage({ message });
  const envelope = { x402Version: 2, scheme: "escrow", network: req.network, payload: { signature, authorization } };
  return Buffer.from(JSON.stringify(envelope)).toString("base64");
}

function paymentReceipt(res) {
  const header = res.headers.get("PAYMENT-RESPONSE") || res.headers.get("X-PAYMENT-RESPONSE");
  if (!header) return null;
  try {
    return JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

export async function askWithWallet(query, { intent, params, fetchFn = fetch, account, budgetUusdc = DEFAULT_BUDGET_UUSDC, timeoutMs = TIMEOUT_MS } = {}) {
  if (!account) {
    const key = (process.env.TELEGRAPH_PAYER_KEY || "").trim();
    if (!key) throw new EngineError("PAYMENT_NOT_CONFIGURED", "TELEGRAPH_PAYER_KEY is not set.", 503);
    const { privateKeyToAccount } = await import("viem/accounts");
    account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  }
  const payload = JSON.stringify({ query, ...(intent ? { intent } : {}), ...(intent && params ? { params } : {}), ...(budgetUusdc >= 10_000 ? { max_budget_usdc: budgetUusdc } : {}) });
  const send = (headers = {}) =>
    fetchFn(`${NODE_URL}/engine/v1/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
      body: payload,
      signal: withTimeout(timeoutMs),
    });

  let first;
  try {
    first = await send();
  } catch (err) {
    throw new EngineError("ENGINE_NETWORK_ERROR", `Could not reach Telegraph: ${err.message}`);
  }
  let res = first;
  let body = await readBody(first);
  if (first.status === 402) {
    const required = paymentRequired(first, body);
    const escrow = (required?.accepts || []).find((a) => a.scheme === "escrow");
    if (!escrow) throw new EngineError("PAYMENT_FAILED", "The node offered no escrow payment for this ask. Nothing was charged.", 402, required);
    res = await send({ "X-PAYMENT": await escrowHeader(account, escrow) });
    body = await readBody(res);
  }
  if (!res.ok) throw refusal(res.status, body, "/engine/v1/ask");
  return { body, receipt: paymentReceipt(res), mode: "wallet", payer: account.address };
}

// Named-miner ask (key mode): one miner we choose, no routing. Same route as
// `anjoman.mjs miner <slug>` in telegraph-mcp. A slug is sent rather than an id,
// since an id can be refused as ambiguous (409). Used only for the second source.
export async function askNamed(miner, query, { intent, params, fetchFn = fetch, key = apiKey(), timeoutMs = TIMEOUT_MS } = {}) {
  if (!key) throw new EngineError("PAYMENT_NOT_CONFIGURED", "TELEGRAPH_API_KEY is not set, so a named miner cannot be asked.", 503);
  let res;
  try {
    res = await fetchFn(`${BACKEND_URL}/engine/ask/${encodeURIComponent(miner)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, ...(intent ? { intent } : {}), ...(intent && params ? { params } : {}) }),
      signal: withTimeout(timeoutMs),
    });
  } catch (err) {
    throw new EngineError(err.name === "TimeoutError" ? "ENGINE_TIMEOUT" : "ENGINE_NETWORK_ERROR", `Could not reach Telegraph: ${err.message}`);
  }
  const body = await readBody(res);
  if (!res.ok) throw refusal(res.status, body, `/engine/ask/${miner}`);
  const node = body && typeof body.result === "object" && body.result !== null ? body.result : { result: body?.result };
  return { body: node, receipt: body?.receipt ?? null, mode: "key" };
}

export async function ask(query, opts = {}) {
  const mode = opts.mode || payMode();
  if (mode === "key") return askWithKey(query, opts);
  if (mode === "wallet") return askWithWallet(query, opts);
  throw new EngineError("PAYMENT_NOT_CONFIGURED", "Set TELEGRAPH_API_KEY (Anjoman key) or TELEGRAPH_PAYER_KEY (escrow wallet) to buy live checks.", 503);
}

// What the node's `fulfillment` says, in one stable shape for receipts.
export function readFulfillment(body, receipt) {
  const f = body?.fulfillment;
  const rows = Array.isArray(f?.payments) ? f.payments : [];
  const paidUusdc = rows.length
    ? rows.reduce((s, p) => s + (Number(p?.amount_uusdc) || 0), 0)
    : Number(receipt?.amount_uusdc ?? receipt?.receipt?.amount_uusdc);
  const priceUsd = Number.isFinite(paidUusdc) && paidUusdc >= 0 && (rows.length || receipt)
    ? Math.round(paidUusdc) / 1e6
    : typeof body?.cost_usd === "number" ? body.cost_usd : null;
  const conflicts = f?.conflicts ?? f?.disagreements ?? null;
  // Key-mode replies seen on 2026-11-27 had no fulfillment block: the paid
  // miner is in the payment receipt, and multi-part answers list a miner per
  // part in result.parts. Both are kept so the receipt still says who answered.
  const parts = Array.isArray(body?.result?.parts)
    ? body.result.parts.map((p) => ({ part: p?.part ?? null, intent: p?.intent ?? null, miner: p?.miner ?? null }))
    : null;
  const payRows = rows.length
    ? rows.map((p) => ({
        minerId: p?.miner_id ?? null,
        minerName: p?.miner_name ?? null,
        amountUsd: Number.isFinite(Number(p?.amount_uusdc)) ? Number(p.amount_uusdc) / 1e6 : null,
        receiptHash: p?.receipt_hash ?? null,
      }))
    : receipt && receipt.amount_uusdc !== undefined
      ? [{ minerId: receipt.miner ?? null, minerName: null, amountUsd: Number(receipt.amount_uusdc) / 1e6, receiptHash: receipt.receipt_hash ?? null }]
      : [];
  return {
    status: f?.status ?? (body?.result !== undefined ? "answered" : "unknown"),
    complete: f ? f.status === "complete" : null,
    provenance: f?.provenance ?? null,
    answeredBy: { minerId: body?.miner_id ?? null, minerName: body?.miner_name ?? null, parts },
    payments: payRows,
    missing: f?.missing_ids ?? null,
    stopped: f?.stopped ?? null,
    conflicts: Array.isArray(conflicts) && conflicts.length ? conflicts : null,
    fieldStatus: body?.field_status ?? null,
    priceUsd,
  };
}

// From AskLens src/answer.js (same author): miners each use their own reply
// shape, so look for the fields they actually use and keep the raw object.
const TEXT_FIELDS = ["summary", "signal", "answer", "result", "response", "text", "message", "output", "verdict"];

function firstString(obj, fields) {
  for (const f of fields) {
    const v = obj[f];
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return null;
}

export function extractAnswer(result) {
  if (result === null || result === undefined) return { text: null, raw: null };
  if (typeof result === "string") return { text: result.trim() || null, raw: result };
  if (typeof result === "number" || typeof result === "boolean") return { text: String(result), raw: result };
  if (Array.isArray(result)) return { text: null, raw: result };
  const direct = firstString(result, TEXT_FIELDS);
  if (direct) return { text: direct, raw: result };
  for (const key of ["data", "body", "payload"]) {
    const nested = result[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const inner = firstString(nested, TEXT_FIELDS);
      if (inner) return { text: inner, raw: result };
    }
  }
  return { text: null, raw: result };
}
