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
  fact: (c) => ({
    intent: INTENTS.QUESTION_ANSWERING,
    question: `Is this statement true? Answer yes or no first, then one sentence why: ${c.text}`,
  }),
  web_fact: (c) => ({
    intent: INTENTS.WEB_SEARCH,
    question: `Search the web: is this statement true? Answer yes or no first, then one sentence why: ${c.text}`,
  }),
};

export function routeClaim(claim) {
  const fn = ROUTES[claim.kind];
  return fn ? fn(claim) : null;
}

export function checkableKinds() {
  return Object.keys(ROUTES);
}
