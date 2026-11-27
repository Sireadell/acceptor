// Claim splitter: turns an order and the delivered work into claims that can
// each be checked on their own.
//
// With ANTHROPIC_API_KEY set, the model splits the work (any job type). Without
// it, a rule-based splitter handles the structured job types below, so the
// whole judge runs with no keys at all. ACCEPTOR_SPLITTER=rules forces the
// rules; if the model call fails, the rules are used and the receipt says so.
//
// Claim shape (extra fields beyond { text, required } are for checkers):
//   { id, text, required, kind, subject, expected, missing? }
// kinds: registration | sanctions | stock_price | crypto_price | fact | web_fact
//        missing (the order asked for it, the seller did not deliver it)
//        unsplit (free text the rules cannot split; never passes)
//
// Structured job types:
//   due_diligence  order { company, jurisdiction?, requires?: ["registration","sanctions"] }
//                  work  { registration: { jurisdiction, active }, sanctions: { match } }
//   price_report   order { assets: [{ symbol, kind: "stock"|"crypto" }], tolerancePct? }
//                  work  { prices: [{ symbol, priceUsd }] }
//   research       work  { claims: [ "text" | { text, required?, web? } ] }

import { askModel, modelReady, parseJsonReply, MODEL } from "./anthropic.js";

const ALIASES = { supplier_check: "due_diligence", company_check: "due_diligence" };

export function orderType(order) {
  const t = String(order?.type || "").toLowerCase();
  return ALIASES[t] || t;
}

function asObject(x) {
  if (x && typeof x === "object") return x;
  if (typeof x === "string") {
    try {
      const parsed = JSON.parse(x);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* free text */
    }
  }
  return null;
}

function missing(id, what) {
  return {
    id,
    text: `The order asked for ${what}, and the delivered work does not include it.`,
    required: true,
    kind: "missing",
    missing: true,
  };
}

function splitDueDiligence(order, work) {
  const company = order.company || work.company;
  const requires = order.requires || ["registration", "sanctions"];
  const claims = [];

  if (work.registration) {
    const r = work.registration;
    const where = r.jurisdiction ? `registered in ${r.jurisdiction}` : "registered";
    const state = r.active === false ? "and not active" : "and active";
    claims.push({
      id: "registration",
      text: `${company} is ${where} ${state}.`,
      required: requires.includes("registration"),
      kind: "registration",
      subject: company,
      expected: { jurisdiction: r.jurisdiction || null, active: r.active !== false },
    });
  } else if (requires.includes("registration")) {
    claims.push(missing("registration", "a corporate registry check"));
  }

  if (work.sanctions && typeof work.sanctions.match === "boolean") {
    claims.push({
      id: "sanctions",
      text: work.sanctions.match
        ? `${company} matches a sanctions list.`
        : `${company} has no match on sanctions lists.`,
      required: requires.includes("sanctions"),
      kind: "sanctions",
      subject: company,
      expected: { match: work.sanctions.match },
    });
  } else if (requires.includes("sanctions")) {
    claims.push(missing("sanctions", "a sanctions screening"));
  }
  return claims;
}

function splitPriceReport(order, work) {
  const tolerancePct = Number(order.tolerancePct ?? 2);
  const delivered = new Map((work.prices || []).map((p) => [String(p.symbol).toUpperCase(), p]));
  const assets = order.assets || (work.prices || []).map((p) => ({ symbol: p.symbol, kind: p.kind }));
  return assets.map((a) => {
    const sym = String(a.symbol).toUpperCase();
    const p = delivered.get(sym);
    if (!p || typeof p.priceUsd !== "number") return missing(`price:${sym}`, `a price for ${sym}`);
    const kind = (a.kind || p.kind) === "crypto" ? "crypto_price" : "stock_price";
    return {
      id: `price:${sym}`,
      text: `${sym} is trading at about $${p.priceUsd} (within ${tolerancePct}%).`,
      required: a.required !== false,
      kind,
      subject: kind === "crypto_price" ? a.name || a.symbol : sym,
      expected: { priceUsd: p.priceUsd, tolerancePct },
    };
  });
}

function splitResearch(order, work) {
  const items = Array.isArray(work.claims) ? work.claims : [];
  const claims = items.map((c, i) => {
    const o = typeof c === "string" ? { text: c } : c;
    return {
      id: `fact:${i + 1}`,
      text: o.text,
      required: o.required !== false,
      kind: o.web ? "web_fact" : "fact",
      subject: o.text,
      expected: { true: true },
    };
  });
  for (const need of order.requires || []) {
    if (!items.some((c) => (typeof c === "string" ? c : c.text).toLowerCase().includes(String(need).toLowerCase()))) {
      claims.push(missing(`topic:${need}`, `a finding about "${need}"`));
    }
  }
  return claims;
}

export function splitByRules(order, deliverable) {
  const work = asObject(deliverable);
  const type = orderType(order);
  if (work && type === "due_diligence") return splitDueDiligence(order, work);
  if (work && type === "price_report") return splitPriceReport(order, work);
  if (work && (type === "research" || Array.isArray(work.claims))) return splitResearch(order, work);
  return [
    {
      id: "unsplit",
      text: "The work is free text that the rule-based splitter cannot break into checkable claims. A model key is needed to judge it.",
      required: true,
      kind: "unsplit",
    },
  ];
}

const SYSTEM = `You split delivered work from a paid AI-agent job into separate factual claims that can each be checked.
Return only JSON: {"claims":[{"text":string,"required":boolean,"kind":string,"subject":string,"expected":object}]}.
kind is one of:
- "registration": a company's registry record. subject = company name. expected = {"jurisdiction": string|null, "active": boolean}
- "sanctions": whether a person or company is on a sanctions list. subject = name. expected = {"match": boolean}
- "stock_price": a US stock price. subject = ticker. expected = {"priceUsd": number, "tolerancePct": 2}
- "crypto_price": a crypto price in USD. subject = coin name. expected = {"priceUsd": number, "tolerancePct": 2}
- "fact": any other checkable statement. subject = the statement. expected = {}
- "missing": something the order asked for that the work does not contain. expected = {}
required is true when the order asked for it or the work's value depends on it.
Do not judge the claims, only split them. Do not invent claims the work does not make.`;

export async function splitByModel(order, deliverable, { ask = askModel } = {}) {
  const user = `ORDER:\n${JSON.stringify(order, null, 2)}\n\nDELIVERED WORK:\n${
    typeof deliverable === "string" ? deliverable : JSON.stringify(deliverable, null, 2)
  }`;
  const { text } = await ask({ system: SYSTEM, user });
  const parsed = parseJsonReply(text);
  const list = Array.isArray(parsed) ? parsed : parsed.claims;
  if (!Array.isArray(list)) throw new Error("model reply had no claims list");
  return list.map((c, i) => ({
    id: `${c.kind || "fact"}:${i + 1}`,
    text: String(c.text || ""),
    required: c.required !== false,
    kind: c.kind || "fact",
    subject: c.subject ?? c.text,
    expected: c.expected || {},
    ...(c.kind === "missing" ? { missing: true } : {}),
  }));
}

// Returns { claims, splitter } where splitter says which method ran.
export async function splitClaims(order, deliverable, opts = {}) {
  const forceRules = process.env.ACCEPTOR_SPLITTER === "rules" || opts.splitter === "rules";
  if (!forceRules && (opts.ask || modelReady())) {
    try {
      const claims = await splitByModel(order, deliverable, opts);
      return { claims, splitter: { method: "model", model: MODEL } };
    } catch (err) {
      return {
        claims: splitByRules(order, deliverable),
        splitter: { method: "rules", note: `model split failed (${err.message}), used rules` },
      };
    }
  }
  return { claims: splitByRules(order, deliverable), splitter: { method: "rules" } };
}
