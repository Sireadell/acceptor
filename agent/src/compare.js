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

// "West Virginia" contains "Virginia": keep only the longest names found.
function jurisdictionsIn(text) {
  const found = JURISDICTIONS.filter((j) => mentions(text, j));
  return found.filter((j) => !found.some((k) => k !== j && k.toLowerCase().includes(j.toLowerCase())));
}

function rawField(raw, names) {
  if (!raw || typeof raw !== "object") return undefined;
  for (const n of names) {
    if (raw[n] !== undefined && raw[n] !== null) return raw[n];
  }
  for (const k of ["data", "result", "body"]) {
    if (raw[k] && typeof raw[k] === "object") {
      const v = rawField(raw[k], names);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

export function compareRegistration(claim, text, raw) {
  const t = lower(text);
  const exp = claim.expected || {};
  if (/\b(no record|not found|no (company|entity) found|could not find)\b/.test(t)) return false;

  let active = null;
  const status = lower(rawField(raw, ["status", "company_status", "entity_status"]));
  const statusText = status || t;
  if (/\b(dissolved|inactive|revoked|struck off|forfeited|cancelled|void)\b/.test(statusText)) active = false;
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
  let match = rawField(raw, ["match", "is_match", "sanctioned", "hit"]);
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

const BY_KIND = {
  registration: compareRegistration,
  sanctions: compareSanctions,
  stock_price: comparePrice,
  crypto_price: comparePrice,
  fact: compareYesNo,
  web_fact: compareYesNo,
};

export function supportsClaim(claim, text, raw) {
  if (text === null && raw === null) return null;
  const fn = BY_KIND[claim.kind];
  return fn ? fn(claim, text ?? "", raw) : null;
}
