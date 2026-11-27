// The built-in checker: one Telegraph question per claim.
//
// Live buying happens only when TELEGRAPH_LIVE=1 (or opts.live === true). Any
// other run replays answers saved in agent/fixtures/telegraph.json, spends
// nothing, and labels every check "recorded" in its receipt. With
// TELEGRAPH_RECORD=1 on a live run, each new answer is saved for later replay.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { routeClaim } from "./intents.js";
import { supportsClaim } from "./compare.js";
import { ask, extractAnswer, payingFetch, EngineError } from "./telegraph.js";
import { askModel, modelReady } from "./anthropic.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FIXTURES = join(HERE, "..", "fixtures", "telegraph.json");
const DEFAULT_PRICE_USD = 0.01;

export function fixtureKey(intent, question) {
  return `${intent}|${String(question).toLowerCase().replace(/\s+/g, " ").trim()}`;
}

function loadFixtures(path) {
  if (!existsSync(path)) return { answers: {} };
  const data = JSON.parse(readFileSync(path, "utf8"));
  return { ...data, answers: data.answers || {} };
}

function saveFixture(path, key, entry) {
  const data = loadFixtures(path);
  data.answers[key] = entry;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

// Second opinion on yes/no claims when the rules cannot read the answer.
async function gradeWithModel(claim, answer) {
  const { text } = await askModel({
    system: "You compare a claim with an answer from a data provider. Reply with one word: SUPPORTS, CONTRADICTS or UNCLEAR.",
    user: `CLAIM: ${claim.text}\nANSWER: ${answer}`,
    maxTokens: 10,
  });
  const t = text.trim().toUpperCase();
  if (t.startsWith("SUPPORTS")) return true;
  if (t.startsWith("CONTRADICTS")) return false;
  return null;
}

export function telegraphChecker(opts = {}) {
  const live = opts.live ?? process.env.TELEGRAPH_LIVE === "1";
  const record = opts.record ?? process.env.TELEGRAPH_RECORD === "1";
  const fixturesPath = opts.fixturesPath || process.env.TELEGRAPH_FIXTURES || DEFAULT_FIXTURES;
  const useModel = opts.useModel ?? modelReady();

  async function judgeAnswer(claim, text, raw) {
    let supports = supportsClaim(claim, text, raw);
    let gradedBy = "rules";
    if (supports === null && text && useModel && (claim.kind === "fact" || claim.kind === "web_fact")) {
      try {
        supports = await gradeWithModel(claim, text);
        gradedBy = "model";
      } catch {
        /* stays null, which means HOLD */
      }
    }
    return { supports, gradedBy };
  }

  async function checkLive(claim, route) {
    const pay = opts.fetchFn ? { fetchFn: opts.fetchFn, decode: opts.decode } : await payingFetch();
    const at = new Date().toISOString();
    try {
      const { body, settlement } = await ask(route.question, pay);
      const { text, raw } = extractAnswer(body.result);
      const { supports, gradedBy } = await judgeAnswer(claim, text, raw);
      const priceUsd = typeof body.cost_usd === "number" ? body.cost_usd : DEFAULT_PRICE_USD;
      if (record) {
        saveFixture(fixturesPath, fixtureKey(route.intent, route.question), {
          origin: "live",
          recordedAt: at,
          question: route.question,
          expectedIntent: route.intent,
          body,
        });
      }
      return {
        source: "telegraph",
        intent: body.intent || route.intent,
        priceUsd,
        answer: text ?? (raw === null ? null : JSON.stringify(raw)),
        supports,
        receipt: {
          mode: "live",
          at,
          question: route.question,
          expectedIntent: route.intent,
          routedIntent: body.intent ?? null,
          intentMatched: body.intent ? body.intent === route.intent : null,
          minerId: body.miner_id ?? null,
          minerName: body.miner_name ?? null,
          signalHash: body.signal_hash ?? null,
          paymentTx: settlement?.transaction ?? settlement?.tx ?? null,
          payer: pay.payer ?? null,
          gradedBy,
        },
      };
    } catch (err) {
      return {
        source: "telegraph",
        intent: route.intent,
        priceUsd: 0,
        answer: null,
        supports: null,
        receipt: {
          mode: "live",
          at,
          question: route.question,
          expectedIntent: route.intent,
          error: err instanceof EngineError ? err.code : "ERROR",
          note: err.message,
        },
      };
    }
  }

  function checkRecorded(claim, route) {
    const key = fixtureKey(route.intent, route.question);
    const entry = loadFixtures(fixturesPath).answers[key];
    if (!entry) {
      return {
        source: "telegraph",
        intent: route.intent,
        priceUsd: 0,
        answer: null,
        supports: null,
        receipt: {
          mode: "recorded",
          found: false,
          question: route.question,
          expectedIntent: route.intent,
          note: "No recorded answer for this question. Run with TELEGRAPH_LIVE=1 to buy one.",
        },
      };
    }
    return { entry, key };
  }

  return {
    name: "telegraph",
    canCheck(claim) {
      return routeClaim(claim) !== null;
    },
    async check(claim) {
      const route = routeClaim(claim);
      if (live) return checkLive(claim, route);

      const hit = checkRecorded(claim, route);
      if (!hit.entry) return hit;
      const { entry } = hit;
      const body = entry.body || {};
      const { text, raw } = extractAnswer(body.result);
      const { supports, gradedBy } = await judgeAnswer(claim, text, raw);
      return {
        source: "telegraph",
        intent: body.intent || route.intent,
        priceUsd: typeof body.cost_usd === "number" ? body.cost_usd : DEFAULT_PRICE_USD,
        answer: text ?? (raw === null ? null : JSON.stringify(raw)),
        supports,
        receipt: {
          mode: "recorded",
          found: true,
          origin: entry.origin || "unknown",
          originNote: entry.note || null,
          recordedAt: entry.recordedAt || null,
          question: route.question,
          expectedIntent: route.intent,
          routedIntent: body.intent ?? null,
          minerName: body.miner_name ?? null,
          signalHash: body.signal_hash ?? null,
          spentUsd: 0,
          gradedBy,
        },
      };
    },
  };
}
