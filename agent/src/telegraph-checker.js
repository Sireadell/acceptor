// The built-in checker: one auto-routed Telegraph ask per claim, through the
// official routes in telegraph.js (Anjoman key first, escrow wallet second).
// Every check carries the node's fulfillment: which miner gave each field,
// what each was paid, and whether the answer was complete. A partial answer,
// or miners that disagree, marks the check so the verdict rule holds the job.
//
// Live buying happens only when TELEGRAPH_LIVE=1 (or opts.live === true). Any
// other run replays answers saved in agent/fixtures/telegraph.json, spends
// nothing, and labels every check "recorded" in its receipt. With
// TELEGRAPH_RECORD=1 on a live run, each new answer is saved for later replay.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { routeClaim } from "./intents.js";
import { explainClaim } from "./compare.js";
import { ask, askNamed, extractAnswer, readFulfillment, payMode, accountBalance, EngineError } from "./telegraph.js";
import { nextBestProvider } from "./providers.js";
import { askModel, modelReady } from "./anthropic.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FIXTURES = join(HERE, "..", "fixtures", "telegraph.json");
const DEFAULT_PRICE_USD = 0.01;

export function fixtureKey(intent, question) {
  return `${intent}|${String(question).toLowerCase().replace(/\s+/g, " ").trim()}`;
}

// Second-source answers are saved apart from routed ones: same question, one named miner.
// A later attempt (a third miner, when the second answer settled nothing) is saved as second2|, and so on.
export function secondFixtureKey(intent, question, attempt = 1) {
  return `${attempt > 1 ? `second${attempt}` : "second"}|${fixtureKey(intent, question)}`;
}

function loadFixtures(path) {
  if (!existsSync(path)) return { answers: {} };
  const data = JSON.parse(readFileSync(path, "utf8"));
  return { ...data, answers: data.answers || {} };
}

function saveFixture(path, key, entry, ledgerRow) {
  const data = loadFixtures(path);
  data.answers[key] = entry;
  if (ledgerRow) data.ledger = [...(data.ledger || []), ledgerRow];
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

// Our own Telegraph miners never count as evidence for our own verdicts. If the
// router hands a question to one anyway, the answer is kept in the receipt, marked
// as ours, and the claim is left unsettled so a second source can decide.
const OWN_MINER_IDS = new Set(["9002", "94217603", ...String(process.env.ACCEPTOR_OWN_MINER_IDS || "").split(",").filter(Boolean)]);
const OWN_MINER_NAMES = /txlens|telegraph sentinel/i;
export function isOwnMiner(body) {
  return OWN_MINER_IDS.has(String(body?.miner_id ?? "")) || OWN_MINER_NAMES.test(String(body?.miner_name ?? ""));
}
function ownGuard(body, judged) {
  if (!isOwnMiner(body)) return judged;
  return { supports: null, gradedBy: judged.gradedBy, matchNote: `Answered by one of our own miners (${body.miner_name ?? body.miner_id}), which does not count as evidence.`, ownMiner: true };
}

function flagsOf(fulfillment) {
  return {
    partial: fulfillment.complete === false,
    conflict: Boolean(fulfillment.conflicts),
  };
}

export function telegraphChecker(opts = {}) {
  const live = opts.live ?? process.env.TELEGRAPH_LIVE === "1";
  const record = opts.record ?? process.env.TELEGRAPH_RECORD === "1";
  const fixturesPath = opts.fixturesPath || process.env.TELEGRAPH_FIXTURES || DEFAULT_FIXTURES;
  const useModel = opts.useModel ?? modelReady();

  async function judgeAnswer(claim, text, raw) {
    const explained = explainClaim(claim, text, raw);
    let supports = explained.supports;
    let gradedBy = "rules";
    const matchNote = explained.note;
    if (supports === null && text && useModel && (claim.kind === "fact" || claim.kind === "web_fact")) {
      try {
        supports = await gradeWithModel(claim, text);
        gradedBy = "model";
      } catch {
        /* stays null, which means HOLD */
      }
    }
    return { supports, gradedBy, matchNote };
  }

  // named: { slug, rank, score, epoch } asks that one miner (second source);
  // without it the node routes the question as usual.
  async function checkLive(claim, route, named = null, attempt = 1) {
    const at = new Date().toISOString();
    const mode = named ? "key" : opts.mode || payMode();
    const tag = named ? { secondSource: named } : {};
    try {
      const { body, receipt: payReceipt, payer } = named
        ? await askNamed(named.slug, route.question, { fetchFn: opts.fetchFn, ...(opts.key ? { key: opts.key } : {}), intent: route.intent, ...(route.params ? { params: route.params } : {}) })
        : await ask(route.question, {
            mode,
            ...(opts.key ? { key: opts.key } : {}),
            fetchFn: opts.fetchFn,
            ...(route.params || opts.sendIntent ? { intent: route.intent } : {}),
            ...(route.params ? { params: route.params } : {}),
          });
      const { text, raw } = extractAnswer(body.result);
      const judged = ownGuard(body, await judgeAnswer(claim, text, raw));
      const { supports, gradedBy, matchNote } = judged;
      const ownMiner = judged.ownMiner === true;
      const fulfillment = readFulfillment(body, payReceipt);
      const priceUsd = fulfillment.priceUsd ?? DEFAULT_PRICE_USD;
      const account = mode === "key" ? await accountBalance({ fetchFn: opts.balanceFetchFn || opts.fetchFn, ...(opts.key ? { key: opts.key } : {}) }) : null;
      if (record) {
        saveFixture(fixturesPath, named ? secondFixtureKey(route.intent, route.question, attempt) : fixtureKey(route.intent, route.question), {
          origin: "live",
          ...tag,
          recordedAt: at,
          payMode: mode,
          question: route.question,
          params: route.params ?? null,
          expectedIntent: route.intent,
          body,
          paymentReceipt: payReceipt ?? null,
          accountAfter: account,
        }, {
          at,
          question: route.question,
          receiptUsd: priceUsd,
          unbilledUsd: account?.unbilledUsd ?? null,
          effectiveBalanceUsd: account?.effectiveBalanceUsd ?? null,
        });
      }
      return {
        source: "telegraph",
        intent: body.intent || route.intent,
        priceUsd,
        answer: text ?? (raw === null ? null : JSON.stringify(raw)),
        supports,
        ...(ownMiner ? { ownMiner: true } : {}),
        ...flagsOf(fulfillment),
        ...(named ? { secondSource: true } : {}),
        receipt: {
          mode: "live",
          payMode: mode,
          at,
          question: route.question,
          expectedIntent: route.intent,
          ...tag,
          routedIntent: body.intent ?? null,
          intentMatched: body.intent ? body.intent === route.intent : null,
          minerId: body.miner_id ?? null,
          minerName: body.miner_name ?? null,
          signalHash: body.signal_hash ?? null,
          paymentReceipt: payReceipt ?? null,
          payer: payer ?? null,
          accountAfter: account,
          fulfillment,
          gradedBy,
          matchNote,
        },
      };
    } catch (err) {
      return {
        source: "telegraph",
        intent: route.intent,
        priceUsd: 0,
        answer: null,
        supports: null,
        ...(named ? { secondSource: true } : {}),
        receipt: {
          mode: "live",
          payMode: mode,
          at,
          question: route.question,
          expectedIntent: route.intent,
          ...tag,
          error: err instanceof EngineError ? err.code : "ERROR",
          note: err.message,
        },
      };
    }
  }

  // second = 1, 2, ... replays that saved second-source answer instead of the routed one.
  function checkRecorded(claim, route, second = 0) {
    const key = second ? secondFixtureKey(route.intent, route.question, Number(second)) : fixtureKey(route.intent, route.question);
    const entry = loadFixtures(fixturesPath).answers[key];
    if (!entry) {
      return {
        source: "telegraph",
        intent: route.intent,
        priceUsd: 0,
        answer: null,
        supports: null,
        ...(second ? { secondSource: true } : {}),
        receipt: {
          mode: "recorded",
          found: false,
          question: route.question,
          expectedIntent: route.intent,
          ...(second ? { secondSource: null } : {}),
          note: second
            ? "No recorded second-source answer for this question. Run with TELEGRAPH_LIVE=1 to buy one."
            : "No recorded answer for this question. Run with TELEGRAPH_LIVE=1 to buy one.",
        },
      };
    }
    return { entry, key };
  }

  async function replay(claim, route, second) {
    const hit = checkRecorded(claim, route, second);
    if (!hit.entry) return hit;
    const { entry } = hit;
    const body = entry.body || {};
    const { text, raw } = extractAnswer(body.result);
    const judged = ownGuard(body, await judgeAnswer(claim, text, raw));
      const { supports, gradedBy, matchNote } = judged;
      const ownMiner = judged.ownMiner === true;
    const fulfillment = readFulfillment(body, entry.paymentReceipt);
    return {
      source: "telegraph",
      intent: body.intent || route.intent,
      priceUsd: fulfillment.priceUsd ?? DEFAULT_PRICE_USD,
      answer: text ?? (raw === null ? null : JSON.stringify(raw)),
      supports,
      ...(ownMiner ? { ownMiner: true } : {}),
      ...flagsOf(fulfillment),
      ...(second ? { secondSource: true } : {}),
      receipt: {
        mode: "recorded",
        found: true,
        origin: entry.origin || "unknown",
        originNote: entry.note || null,
        recordedAt: entry.recordedAt || null,
        question: route.question,
        expectedIntent: route.intent,
        ...(second ? { secondSource: entry.secondSource ?? null } : {}),
        routedIntent: body.intent ?? null,
        minerName: body.miner_name ?? null,
        signalHash: body.signal_hash ?? null,
        payMode: entry.payMode ?? null,
        fulfillment,
        spentUsd: 0,
        gradedBy,
        matchNote,
      },
    };
  }

  return {
    name: "telegraph",
    canCheck(claim) {
      return routeClaim(claim) !== null;
    },
    async check(claim) {
      const route = routeClaim(claim);
      if (live) return checkLive(claim, route);
      return replay(claim, route, 0);
    },
    // Second source: ask the best-scoring miner not yet asked (never one of
    // ours), once. No miner left, or any error, leaves the claim unsettled:
    // never a pass.
    async recheck(claim, { exclude = [], attempt = 1 } = {}) {
      const route = routeClaim(claim);
      if (!route) return null;
      if (!live) return replay(claim, route, attempt);
      const unsettled = (note, error) => ({
        source: "telegraph",
        intent: route.intent,
        priceUsd: 0,
        answer: null,
        supports: null,
        secondSource: true,
        receipt: { mode: "live", question: route.question, expectedIntent: route.intent, secondSource: null, ...(error ? { error } : {}), note },
      });
      let named;
      try {
        named = await (opts.nextBest || nextBestProvider)(route.intent, { exclude, ...(opts.scoresFetchFn ? { fetchFn: opts.scoresFetchFn } : {}) });
      } catch (err) {
        return unsettled(`Could not read miner rankings: ${err.message}`, "RANKING_UNAVAILABLE");
      }
      if (!named) return unsettled("No other scored miner on this intent to ask.");
      return checkLive(claim, route, named, attempt);
    },
  };
}
