// Which Telegraph intent a claim is checked against, and how the question is
// worded. Intent ids are the live ones from Telegraph's integration list
// (checked 2026-11-27), four of which carry a _GENERAL suffix.
//
// Telegraph's router still picks the intent and the miner from the question
// text. We only send a question worded for the intent we expect, then record
// what the router actually chose next to what we expected.
//
// Questions are neutral on purpose: they ask where a company is registered,
// not "is it registered in Nevada", so the answer cannot be led by the claim.

export const INTENTS = {
  CORPORATE_REGISTRY_LOOKUP: "CORPORATE_REGISTRY_LOOKUP_GENERAL",
  SANCTIONS_SCREENING_MATCH: "SANCTIONS_SCREENING_MATCH_GENERAL",
  STOCK_PRICE_US_EQUITY: "STOCK_PRICE_US_EQUITY",
  CRYPTO_PRICE_USD: "CRYPTO_PRICE_USD",
  QUESTION_ANSWERING: "QUESTION_ANSWERING_GENERAL",
  WEB_SEARCH: "WEB_SEARCH_GENERAL",
  REGULATORY_FILING_MONITOR: "REGULATORY_FILING_MONITOR_GENERAL",
  SKU_IN_STOCK: "SKU_IN_STOCK_GENERAL",
  LIVE_SHELF_PRICE: "LIVE_SHELF_PRICE_GENERAL",
  URL_SAFE: "URL_SAFE_GENERAL",
};

// claim.kind -> intent + question
const ROUTES = {
  // The registry intent takes params { company, jurisdiction } and answers
  // { active, jurisdiction, legal_name, ... } (from /engine/v1/intents). A plain
  // question was routed to company-profile enrichment on 2026-11-27, so when the
  // claim names a jurisdiction we send the intent and its params: the node still
  // picks the miner, we only say which register to search. A company not found
  // in the claimed register comes back inactive or not found, which contradicts.
  registration: (c) =>
    c.expected?.jurisdiction
      ? {
          intent: INTENTS.CORPORATE_REGISTRY_LOOKUP,
          question: `Look up ${c.subject} in the ${c.expected.jurisdiction} corporate registry. Is it registered there and active?`,
          params: { company: String(c.subject), jurisdiction: String(c.expected.jurisdiction) },
        }
      : {
          intent: INTENTS.CORPORATE_REGISTRY_LOOKUP,
          question: `Look up ${c.subject} in the corporate registry. In which jurisdiction is it registered, and is it active?`,
        },
  sanctions: (c) => ({
    intent: INTENTS.SANCTIONS_SCREENING_MATCH,
    question: `Screen "${c.subject}" against sanctions lists (OFAC SDN, UN, EU, UK). Is there a match?`,
  }),
  stock_price: (c) => ({
    intent: INTENTS.STOCK_PRICE_US_EQUITY,
    question: `What is the current price of ${String(c.subject).toUpperCase()} stock in US dollars?`,
  }),
  crypto_price: (c) => ({
    intent: INTENTS.CRYPTO_PRICE_USD,
    question: `What is the current price of ${c.subject} in US dollars?`,
  }),
  // Filing claims ask what the company filed, not whether the seller's filing exists.
  filing: (c) => ({
    intent: INTENTS.REGULATORY_FILING_MONITOR,
    question: `What is the most recent ${c.expected?.form || "regulatory"} filing by ${c.subject}, and on what date was it filed?`,
  }),
  in_stock: (c) => ({
    intent: INTENTS.SKU_IN_STOCK,
    question: `Is "${c.subject}" in stock right now${c.expected?.store ? ` at ${c.expected.store}` : ""}?`,
  }),
  shelf_price: (c) => ({
    intent: INTENTS.LIVE_SHELF_PRICE,
    question: `What is the current price of "${c.subject}"${c.expected?.store ? ` at ${c.expected.store}` : ""} in US dollars?`,
  }),
  url_safe: (c) => ({
    intent: INTENTS.URL_SAFE,
    question: `Is this URL safe to visit and buy from: ${c.subject}`,
  }),
  fact: (c) => ({
    intent: INTENTS.QUESTION_ANSWERING,
    question: `Is this statement true? Answer yes or no first, then one sentence why: ${c.text}`,
  }),
  web_fact: (c) => ({
    intent: INTENTS.WEB_SEARCH,
    question: `Search the web: is this statement true? Answer yes or no first, then one sentence why: ${c.text}`,
  }),
  // Appeal evidence: the seller points at a public source; Telegraph reads it.
  evidence: (c) => ({
    intent: INTENTS.WEB_SEARCH,
    question: `Open ${c.expected?.source} and say whether it shows this is true. Answer yes or no first, then one sentence why: ${c.subject}`,
  }),
};

export function routeClaim(claim) {
  const fn = ROUTES[claim.kind];
  return fn ? fn(claim) : null;
}

export function checkableKinds() {
  return Object.keys(ROUTES);
}
