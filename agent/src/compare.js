// Does a Telegraph answer back the claim? Returns true, false, or null.
// null means the answer does not settle it (unclear, off topic, empty), and the
// verdict rule turns that into HOLD, never into a pass.

const JURISDICTIONS = [
  "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware",
  "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky",
  "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota", "Mississippi",
  "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire", "New Jersey", "New Mexico",
  "New York", "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon", "Pennsylvania",
  "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont",
  "Virginia", "Washington", "West Virginia", "Wisconsin", "Wyoming",
  "England and Wales", "Scotland", "Ireland", "United Kingdom", "Germany", "France", "Netherlands",
  "Singapore", "Hong Kong", "Cayman Islands", "British Virgin Islands", "Canada", "Ontario",
  "Australia", "India", "Nigeria", "Kenya", "South Africa", "Japan", "Switzerland", "Luxembourg",
];

const lower = (s) => String(s ?? "").toLowerCase();

function mentions(text, name) {
  const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  return re.test(text);
}

// Registries often give ISO 3166-2 codes ("US-DE"). Turn the US ones into names.
const US_CODES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
  OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia",
  WI: "Wisconsin", WY: "Wyoming",
};

export function expandJurisdictionCodes(text) {
  return String(text ?? "").replace(/\bUS-([A-Z]{2})\b/g, (m, c) => (US_CODES[c] ? `${US_CODES[c]} (${m})` : m));
}

// "Stripe, Inc." and "STRIPE INC" are one name; "Stripe Global Holdings Inc." is another company.
const SUFFIXES = new Set(["inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "company", "plc", "gmbh", "sa", "ag", "bv", "nv", "the"]);
export function normaliseName(name) {
  return lower(name)
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !SUFFIXES.has(w))
    .join(" ");
}

// When the registry names the entity it found and it is not the claimed one,
// the answer is about another company and cannot settle the claim.
export function entityMismatch(claim, raw) {
  if (claim.kind !== "registration" || !claim.subject) return null;
  const found = rawField(raw, ["legal_name", "company_name", "entity_name", "name"]);
  if (typeof found !== "string" || !found.trim()) return null;
  return normaliseName(found) === normaliseName(claim.subject) ? null : found;
}

// "West Virginia" contains "Virginia": keep only the longest names found.
function jurisdictionsIn(text) {
  text = expandJurisdictionCodes(text);
  const found = JURISDICTIONS.filter((j) => mentions(text, j));
  return found.filter((j) => !found.some((k) => k !== j && k.toLowerCase().includes(j.toLowerCase())));
}

function rawField(raw, names) {
  if (!raw || typeof raw !== "object") return undefined;
  for (const n of names) {
    if (raw[n] !== undefined && raw[n] !== null) return raw[n];
  }
  for (const k of ["data", "result", "body", "fields"]) {
    if (raw[k] && typeof raw[k] === "object") {
      const v = rawField(raw[k], names);
      if (v !== undefined) return v;
    }
  }
  // Multi-part answers: { parts: [{ intent, miner, fields: {...} }] }
  if (Array.isArray(raw.parts)) {
    for (const p of raw.parts) {
      const v = rawField(p?.fields, names);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

export function compareRegistration(claim, text, raw) {
  const t = lower(text);
  const exp = claim.expected || {};
  if (/\b(no record|not found|no (company|entity) found|could not find)\b/.test(t)) return false;

  // The registry intent's scored field is a boolean `active`; it wins over text.
  let active = null;
  const flag = rawField(raw, ["active", "registered", "is_active"]);
  if (typeof flag === "boolean") active = flag;
  const status = lower(rawField(raw, ["status", "company_status", "entity_status", "registration_status"]));
  const statusText = status || t;
  if (active !== null) {
    /* keep the registry's own flag */
  } else if (/\b(dissolved|inactive|revoked|struck off|forfeited|cancelled|void|closed)\b/.test(statusText)) active = false;
  else if (/\b(active|good standing|registered|existing|live)\b/.test(statusText)) active = true;

  let jurisdictionOk = null;
  if (exp.jurisdiction) {
    const rawJ = rawField(raw, ["jurisdiction", "state", "country", "registered_in"]);
    const hay = rawJ ? String(rawJ) : text;
    const claimed = String(exp.jurisdiction).toLowerCase();
    const known = JURISDICTIONS.some((j) => j.toLowerCase() === claimed);
    const found = jurisdictionsIn(hay);
    if (found.length > 0) {
      jurisdictionOk = found.some((j) => j.toLowerCase() === claimed) || (!known && mentions(hay, exp.jurisdiction));
    } else if (mentions(hay, exp.jurisdiction)) {
      jurisdictionOk = true;
    }
  }

  if (jurisdictionOk === false) return false;
  if (active !== null && active !== (exp.active !== false)) return false;
  if (exp.jurisdiction && jurisdictionOk === null) return null;
  if (active === null) return null;
  return true;
}

export function compareSanctions(claim, text, raw) {
  const exp = claim.expected || {};
  let match = rawField(raw, ["match", "matched", "is_match", "sanctioned", "hit"]);
  if (typeof match !== "boolean") {
    const n = rawField(raw, ["match_count", "matches_count", "hits"]);
    if (typeof n === "number") match = n > 0;
    else if (Array.isArray(rawField(raw, ["matches"]))) match = rawField(raw, ["matches"]).length > 0;
  }
  if (typeof match !== "boolean") {
    const t = lower(text);
    if (/\b(no (match|matches|hits?)|not (listed|found|on)|clear|no sanctions)\b/.test(t)) match = false;
    else if (/\b(match(es|ed)?|listed|designated|sanctioned|hit)\b/.test(t)) match = true;
  }
  if (typeof match !== "boolean") return null;
  return match === Boolean(exp.match);
}

export function parsePrice(text, raw) {
  const v = rawField(raw, ["price_usd", "priceUsd", "price", "usd", "current_price", "value"]);
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && Number.isFinite(Number(v.replace(/[$,]/g, "")))) return Number(v.replace(/[$,]/g, ""));
  const m = String(text ?? "").match(/\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)|([0-9][0-9,]*(?:\.[0-9]+)?)\s?(?:usd|dollars)/i);
  if (!m) return null;
  return Number((m[1] || m[2]).replace(/,/g, ""));
}

export function comparePrice(claim, text, raw) {
  const exp = claim.expected || {};
  const actual = parsePrice(text, raw);
  if (actual === null || !(actual > 0) || typeof exp.priceUsd !== "number") return null;
  const tol = Number(exp.tolerancePct ?? 2) / 100;
  return Math.abs(exp.priceUsd - actual) / actual <= tol;
}

export function compareYesNo(_claim, text) {
  const t = lower(text).trim();
  if (/^(yes|true|correct|accurate)\b/.test(t)) return true;
  if (/^(no|false|incorrect|inaccurate|not true)\b/.test(t)) return false;
  return null;
}

// Stock: the answer's own in_stock flag wins over text. "out of stock" is read
// before "in stock" because the first contains the second.
export function compareInStock(claim, text, raw) {
  let inStock = rawField(raw, ["in_stock", "inStock", "available", "is_available"]);
  if (typeof inStock !== "boolean") {
    const t = lower(text);
    if (/\b(out of stock|sold out|unavailable|not (in stock|available)|backorder(ed)?)\b/.test(t)) inStock = false;
    else if (/\b(in stock|available( now)?|ships (today|now))\b/.test(t)) inStock = true;
  }
  if (typeof inStock !== "boolean") return null;
  return inStock === (claim.expected?.inStock !== false);
}

// URL safety: a seller saying "safe" is backed only by a clear safe verdict.
export function compareUrlSafe(claim, text, raw) {
  let safe = rawField(raw, ["safe", "is_safe"]);
  if (typeof safe !== "boolean") {
    const verdict = lower(rawField(raw, ["verdict", "label", "status"]));
    const t = verdict || lower(text);
    if (/\b(unsafe|malicious|phishing|malware|suspicious|dangerous|not safe)\b/.test(t)) safe = false;
    else if (/\b(safe|clean|benign|harmless)\b/.test(t)) safe = true;
  }
  if (typeof safe !== "boolean") return null;
  return safe === (claim.expected?.safe !== false);
}

// Filing: the claimed filing date must match the latest one the monitor finds.
// A form type, when both sides name one, must match too.
export function compareFiling(claim, text, raw) {
  const exp = claim.expected || {};
  if (!exp.date) return null;
  const rawDate = rawField(raw, ["filing_date", "filed_at", "filedAt", "latest_filing_date", "date"]);
  const dates = String(rawDate ?? text ?? "").match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (!dates || dates.length === 0) return null;
  const form = rawField(raw, ["form", "form_type", "filing_type"]);
  const squash = (s) => lower(s).replace(/[\s-]/g, "");
  if (exp.form && typeof form === "string" && form.trim() && squash(form) !== squash(exp.form)) return false;
  return rawDate ? dates[0] === String(exp.date) : dates.includes(String(exp.date));
}

const BY_KIND = {
  filing: compareFiling,
  in_stock: compareInStock,
  shelf_price: comparePrice,
  url_safe: compareUrlSafe,
  registration: compareRegistration,
  sanctions: compareSanctions,
  stock_price: comparePrice,
  crypto_price: comparePrice,
  fact: compareYesNo,
  web_fact: compareYesNo,
  evidence: compareYesNo,
};

export function supportsClaim(claim, text, raw) {
  return explainClaim(claim, text, raw).supports;
}

// Same as supportsClaim, plus a plain note when the answer is set aside.
export function explainClaim(claim, text, raw) {
  if (text === null && raw === null) return { supports: null, note: "empty answer" };
  const other = entityMismatch(claim, raw);
  if (other) return { supports: null, note: `The registry answered for "${other}", a different company from "${claim.subject}".` };
  const fn = BY_KIND[claim.kind];
  return { supports: fn ? fn(claim, text ?? "", raw) : null, note: null };
}
