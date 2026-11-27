// Talking to Telegraph's Engine, paid per question by x402 on Base Sepolia.
//
// Payment and engine code copied from AskLens (C:\Users\DELL\asklens\src\telegraph.js
// and src/answer.js, same author), trimmed to what the judge needs. Each /v1/ask
// call is x402-gated: the first try comes back 402 with the price, the wrapped
// fetch signs a test-USDC payment and retries. Settlement only happens on a 2xx,
// so a question the Engine refuses (422) is free.
//
// Only the auto-routed /v1/ask is used. Telegraph's router picks the intent and
// the miner; Acceptor never names a provider.

export const ENGINE_URL = (process.env.TELEGRAPH_ENGINE_URL || "https://devnode.telegraphprotocol.com/engine").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.TELEGRAPH_TIMEOUT_MS) || 90_000;

export class EngineError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

let cached = null;

// Builds the paying fetch from TELEGRAPH_PAYER_KEY (a Base Sepolia test wallet
// holding test USDC). Loaded lazily so replay runs never import payment code.
export async function payingFetch() {
  if (cached) return cached;
  const key = (process.env.TELEGRAPH_PAYER_KEY || "").trim();
  if (!key) {
    throw new EngineError("PAYMENT_NOT_CONFIGURED", "TELEGRAPH_PAYER_KEY is not set, so live checks cannot be paid for.", 503);
  }
  const [{ x402Client, wrapFetchWithPayment, decodePaymentResponseHeader }, { registerExactEvmScheme }, { privateKeyToAccount }] =
    await Promise.all([import("@x402/fetch"), import("@x402/evm/exact/client"), import("viem/accounts")]);
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: account });
  cached = { fetchFn: wrapFetchWithPayment(fetch, client), decode: decodePaymentResponseHeader, payer: account.address };
  return cached;
}

export async function ask(query, { fetchFn, decode, timeoutMs = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchFn(`${ENGINE_URL}/v1/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw new EngineError("ENGINE_TIMEOUT", `Telegraph took longer than ${timeoutMs}ms.`, 504);
    throw new EngineError("ENGINE_NETWORK_ERROR", `Could not reach Telegraph: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* handled below */
  }
  if (res.status === 402) throw new EngineError("PAYMENT_FAILED", "Payment did not go through; the payer's test USDC may be empty.", 402);
  if (res.status === 422) throw new EngineError("REQUEST_REFUSED", body?.warnings?.[0] || "Telegraph refused the question before running it. Not charged.", 422);
  if (!res.ok) throw new EngineError("ENGINE_HTTP_ERROR", `Telegraph returned HTTP ${res.status}.`);
  if (!body) throw new EngineError("ENGINE_INVALID_JSON", "Telegraph returned a reply that could not be read.");

  let settlement = null;
  const header = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
  if (header && decode) {
    try {
      settlement = decode(header);
    } catch {
      settlement = null;
    }
  }
  return { body, settlement };
}

// From AskLens src/answer.js: miners each use their own reply shape, so look
// for the fields they actually use and keep the raw object as well.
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
