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
//        filing | in_stock | shelf_price | url_safe
//        order_term (a term of the order settled with no outside call)
//        missing (the order asked for it, the seller did not deliver it)
//        unsplit (free text the rules cannot split; never passes)
//
// Structured job types:
//   due_diligence  order { company, jurisdiction?, requires?: ["registration","sanctions"] }
//                  work  { registration: { jurisdiction, active }, sanctions: { match } }
//   price_report   order { assets: [{ symbol, kind: "stock"|"crypto" }], tolerancePct? }
//                  work  { prices: [{ symbol, priceUsd }] }
//   research       work  { claims: [ "text" | { text, required?, web? } | { kind, subject, expected, text?, required? } ] }
//   market_brief   order { assets: [...], filings?: [{ company, form? }], tolerancePct? }   (mission 10)
//                  work  { prices: [{ symbol, priceUsd }], filings: [{ company, form, date }] }
//   checkout       order { item, maxPriceUsd?, store?, tolerancePct? }                     (mission 15)
//                  work  { item, store, url, priceUsd, inStock }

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
  // A counterparty check: the seller reports a recommendation (PROCEED, REVIEW or
  // DECLINE). Only an outside check that runs that kind of check can settle it.
  const wantsCounterparty = requires.includes("counterparty_check");
  const delivered = work.counterparty && typeof work.counterparty.recommendation === "string" ? work.counterparty.recommendation.toUpperCase() : null;
  if (delivered) {
    claims.push({
      id: "counterparty",
      text: `A counterparty check on ${company} recommends ${delivered}.`,
      required: wantsCounterparty,
      kind: "counterparty-diligence",
      subject: company,
      expected: {
        entity: company,
        jurisdiction: order.jurisdiction || work.registration?.jurisdiction || null,
        recommendation: delivered,
        ...(Array.isArray(order.wallets) ? { wallets: order.wallets } : {}),
        ...(order.purpose ? { purpose: order.purpose } : {}),
      },
    });
  } else if (wantsCounterparty) {
    claims.push(missing("counterparty", "a counterparty check"));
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

// A term of the order the work can be checked against with no outside call,
// such as "price at or under the buyer's cap". Settled by the order-terms checker.
function orderTerm(id, text, ok) {
  return { id, text, required: true, kind: "order_term", subject: text, expected: { ok } };
}

const key = (s) => String(s ?? "").trim().toLowerCase();

// Mission 10: a market brief sold by a model agent. Prices plus the latest filing.
function splitMarketBrief(order, work) {
  const claims = splitPriceReport(order, work);
  const delivered = new Map((work.filings || []).map((f) => [key(f.company), f]));
  for (const want of order.filings || []) {
    const f = delivered.get(key(want.company));
    const id = `filing:${want.company}`;
    if (!f || !f.date) {
      claims.push(missing(id, `the latest ${want.form ? `${want.form} ` : ""}filing for ${want.company}`));
      continue;
    }
    claims.push({
      id,
      text: `${want.company}'s latest ${f.form || want.form || "filing"} was filed on ${f.date}.`,
      required: want.required !== false,
      kind: "filing",
      subject: want.company,
      expected: { date: String(f.date), form: f.form || want.form || null },
    });
  }
  return claims;
}

// Mission 15: a shopping agent says an item can be bought now. The buyer's agent
// only pays once stock, price and the store link are confirmed.
function splitCheckout(order, work) {
  const item = order.item || work.item;
  const store = work.store || order.store || null;
  const at = store ? ` at ${store}` : "";
  const claims = [];

  if (typeof work.inStock === "boolean") {
    claims.push({
      id: "stock",
      text: `${item} is ${work.inStock ? "in stock" : "out of stock"}${at}.`,
      required: true,
      kind: "in_stock",
      subject: item,
      expected: { inStock: work.inStock, store },
    });
    if (!work.inStock) claims.push(orderTerm("term:in-stock", `The order needs ${item} in stock; the seller reports it is not.`, false));
  } else {
    claims.push(missing("stock", `whether ${item} is in stock`));
  }

  if (typeof work.priceUsd === "number") {
    claims.push({
      id: "price",
      text: `${item} costs $${work.priceUsd}${at}.`,
      required: true,
      kind: "shelf_price",
      subject: item,
      expected: { priceUsd: work.priceUsd, tolerancePct: Number(order.tolerancePct ?? 3), store },
    });
    if (typeof order.maxPriceUsd === "number") {
      const ok = work.priceUsd <= order.maxPriceUsd;
      claims.push(
        orderTerm("term:price-cap", `The price $${work.priceUsd} is ${ok ? "at or under" : "over"} the buyer's cap of $${order.maxPriceUsd}.`, ok)
      );
    }
  } else {
    claims.push(missing("price", `a price for ${item}`));
  }

  if (work.url) {
    claims.push({
      id: "url",
      text: `The checkout link ${work.url} is safe.`,
      required: true,
      kind: "url_safe",
      subject: work.url,
      expected: { safe: true },
    });
  } else if (order.requireUrl !== false) {
    claims.push(missing("url", "a checkout link"));
  }
  return claims;
}

function splitResearch(order, work) {
  const items = Array.isArray(work.claims) ? work.claims : [];
  const claims = items.map((c, i) => {
    const o = typeof c === "string" ? { text: c } : c;
    // A finding may name a structured kind (registration, sanctions, stock_price,
    // crypto_price, filing) with a subject and expected values, so it settles
    // against a live data intent instead of a free-text opinion.
    if (o.kind && o.kind !== "fact" && o.kind !== "web_fact" && o.subject) {
      return {
        id: `${o.kind}:${i + 1}`,
        text: o.text || `${o.subject} (${o.kind})`,
        required: o.required !== false,
        kind: o.kind,
        subject: o.subject,
        expected: o.expected || {},
      };
    }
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
    if (!items.some((c) => (typeof c === "string" ? c : `${c.text || ""} ${c.subject || ""}`).toLowerCase().includes(String(need).toLowerCase()))) {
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
  if (work && type === "market_brief") return splitMarketBrief(order, work);
  if (work && type === "checkout") return splitCheckout(order, work);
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
- "filing": a company's latest regulatory filing. subject = company. expected = {"date": "YYYY-MM-DD", "form": string|null}
- "in_stock": whether an item is in stock. subject = item. expected = {"inStock": boolean, "store": string|null}
- "shelf_price": a store's price for an item. subject = item. expected = {"priceUsd": number, "tolerancePct": 3, "store": string|null}
- "url_safe": whether a link is safe to use. subject = the URL. expected = {"safe": boolean}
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
