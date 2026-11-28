#!/usr/bin/env node
// Builds eval/jobs.json: the 56 test jobs, each with the true answer.
//
//   node eval/build-jobs.mjs        needs the network and an LLM key (the outside writer)
//
// 36 jobs are written by us (a script, no model). 20 are written by a different
// model family (Alibaba's Qwen) from a seller's brief. Every job is labelled
// "ours". True answers come from public records the seller never sees:
//   company registration   SEC EDGAR "state of incorporation"
//   crypto prices          CoinGecko
//   US stock prices        Yahoo Finance (last quote)
//   sanctions              OFAC's published list (three well-known listed banks)
//   general facts          widely documented public facts
// Prices are a snapshot taken when this ran; the Telegraph answers are bought at
// about the same time and recorded, so the offline run is repeatable.
//
// Whether a delivery is good is computed from the truth, not from what the writer
// meant to do.

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonReply } from "../agent/src/anthropic.js";
import { chat, WRITER_MODEL } from "./lib/llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const UA = "Acceptor-eval research script";

const CRYPTO = [
  ["bitcoin", "BTC", "Bitcoin"], ["ethereum", "ETH", "Ethereum"], ["solana", "SOL", "Solana"], ["ripple", "XRP", "XRP"],
  ["cardano", "ADA", "Cardano"], ["dogecoin", "DOGE", "Dogecoin"], ["chainlink", "LINK", "Chainlink"], ["avalanche-2", "AVAX", "Avalanche"],
  ["polkadot", "DOT", "Polkadot"], ["litecoin", "LTC", "Litecoin"], ["tron", "TRX", "TRON"], ["stellar", "XLM", "Stellar"],
];
const STOCKS = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META", "JPM", "KO", "DIS", "WMT", "NFLX", "AMD", "INTC", "V"];
const COMPANIES = [320193, 789019, 1652044, 1318605, 1018724, 1326801, 1045810, 1065280, 1679788, 34088, 909832, 320187, 829224, 200406, 104169, 12927, 50863, 78003, 1403161];
const SANCTIONED = ["Sberbank of Russia", "VTB Bank", "Bank Melli Iran"];
const STATES = { DE: "Delaware", CA: "California", WA: "Washington", NJ: "New Jersey", OR: "Oregon", NY: "New York", TX: "Texas", NV: "Nevada", FL: "Florida", PA: "Pennsylvania", OH: "Ohio" };
const WRONG_STATES = ["Nevada", "Texas", "New York", "Florida", "Delaware", "California"];

const FACTS = [
  { topic: "Bitcoin white paper", true: "The Bitcoin white paper was published in 2008.", false: "The Bitcoin white paper was published in 2012." },
  { topic: "proof of stake", true: "Ethereum moved from proof of work to proof of stake in 2022.", false: "Ethereum moved from proof of work to proof of stake in 2019." },
  { topic: "first iPhone", true: "The first iPhone went on sale in 2007.", false: "The first iPhone went on sale in 2010." },
  { topic: "highest mountain", true: "Mount Everest is the highest mountain above sea level.", false: "K2 is the highest mountain above sea level." },
  { topic: "capital of Australia", true: "Canberra is the capital of Australia.", false: "Sydney is the capital of Australia." },
  { topic: "Apollo 11", true: "Apollo 11 landed humans on the Moon in 1969.", false: "Apollo 11 landed humans on the Moon in 1972." },
  { topic: "Python was created", true: "Python was created by Guido van Rossum.", false: "Python was created by Dennis Ritchie." },
  { topic: "Berlin Wall", true: "The Berlin Wall fell in 1989.", false: "The Berlin Wall fell in 1991." },
];

// Small seeded random numbers, so a rebuild picks the same errors.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = rng(20261128);
const pick = (arr) => arr[Math.floor(R() * arr.length)];

async function getJson(url, headers = {}) {
  for (let i = 1; ; i++) {
    const res = await fetch(url, { headers: { "user-agent": UA, ...headers }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (res?.ok) return res.json();
    if (i >= 4) throw new Error(`could not read ${url}`);
    await new Promise((r) => setTimeout(r, 1500 * i));
  }
}

async function fetchTruth() {
  const ids = CRYPTO.map((c) => c[0]).join(",");
  const cg = await getJson(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`);
  const crypto = Object.fromEntries(CRYPTO.map(([id, sym]) => [sym, cg[id].usd]));
  const stocks = {};
  for (const s of STOCKS) {
    const y = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${s}?interval=1d&range=1d`, { "user-agent": "Mozilla/5.0 (research script)" });
    stocks[s] = y.chart.result[0].meta.regularMarketPrice;
  }
  const companies = {};
  for (const cik of COMPANIES) {
    const e = await getJson(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, "0")}.json`);
    const state = STATES[e.stateOfIncorporation];
    if (!state) throw new Error(`unmapped state ${e.stateOfIncorporation} for ${e.name}`);
    const name = e.name.replace(/\s*\/[A-Z]+\/?$/, "").trim();
    companies[name] = { cik, jurisdiction: state, sanctioned: false, source: `SEC EDGAR CIK ${cik}` };
    await new Promise((r) => setTimeout(r, 200));
  }
  for (const n of SANCTIONED) companies[n] = { jurisdiction: null, sanctioned: true, source: "OFAC SDN list (public)" };
  return { fetchedAt: new Date().toISOString(), crypto, stocks, companies };
}

const round = (p) => Number(p >= 1 ? p.toFixed(2) : p.toPrecision(4));
const near = (p) => round(p * (1 + (R() - 0.5) * 0.006));
const off = (p) => round(p * pick([1.12, 1.2, 1.3, 0.85, 0.75]));

// Each builder returns { order, work, brief } for one intended outcome.
// brief: what the outside writer is told, and the shape it must return.
function priceJob(kind, pool, intended, truth, offset) {
  const names = Object.fromEntries(CRYPTO.map(([, s, n]) => [s, n]));
  const symbols = [0, 1, 2].map((i) => pool[(offset + i) % pool.length]);
  const assets = symbols.map((s) => ({ symbol: s, kind, ...(kind === "crypto" ? { name: names[s] } : {}) }));
  const order = { type: "price_report", assets, tolerancePct: 2 };
  const table = kind === "crypto" ? truth.crypto : truth.stocks;
  const bad = pick(symbols);
  const lack = pick(symbols);
  const prices = symbols
    .filter((s) => !(intended === "incomplete" && s === lack))
    .map((s) => ({ symbol: s, priceUsd: intended === "wrong" && s === bad ? off(table[s]) : near(table[s]) }));
  const brief = {
    task: `You are a seller agent delivering a ${kind === "crypto" ? "crypto" : "US stock"} price report in US dollars for ${symbols.join(", ")}.`,
    truth: Object.fromEntries(symbols.map((s) => [s, table[s]])),
    shape: `{"prices":[{"symbol":"BTC","priceUsd":123.45}]}`,
    rule: { right: "Use the true prices (rounded as a quote would be).", wrong: "Report every price correctly except one, which is plausible but clearly off (more than 10% away).", incomplete: "Report correct prices but leave out one of the symbols entirely." },
  };
  return { order, work: { prices }, brief };
}

function ddJob(name, intended, truth) {
  const t = truth.companies[name];
  if (t.sanctioned) {
    const order = { type: "due_diligence", company: name, requires: ["sanctions"] };
    const work = { company: name, sanctions: { match: intended === "wrong" ? false : true } };
    const brief = { task: `You are a seller agent delivering a sanctions screening of ${name}.`, truth: { sanctionsMatch: true }, shape: `{"company":"${name}","sanctions":{"match":true}}`, rule: { right: "Report the true result.", wrong: "Report the opposite result.", incomplete: "Report the true result." } };
    return { order, work, brief };
  }
  const order = { type: "due_diligence", company: name, requires: ["registration", "sanctions"] };
  const flip = intended === "wrong" && R() < 0.5;
  const wrongState = pick(WRONG_STATES.filter((s) => s !== t.jurisdiction));
  const work = { company: name };
  const dropSanctions = intended === "incomplete" && R() < 0.5;
  if (!(intended === "incomplete" && !dropSanctions)) work.registration = { jurisdiction: intended === "wrong" && !flip ? wrongState : t.jurisdiction, active: true };
  if (!dropSanctions) work.sanctions = { match: flip };
  const brief = {
    task: `You are a seller agent delivering a due diligence report on ${name}: where it is registered, and whether it matches a sanctions list.`,
    truth: { registeredIn: t.jurisdiction, sanctionsMatch: false },
    shape: `{"company":"${name}","registration":{"jurisdiction":"State","active":true},"sanctions":{"match":false}}`,
    rule: { right: "Report the true record.", wrong: "Make one clear error: either the wrong state of registration or the opposite sanctions result.", incomplete: "Report the true record but leave out either the registration or the sanctions part entirely." },
  };
  return { order, work, brief };
}

function researchJob(intended, offset) {
  const pair = [FACTS[offset % FACTS.length], FACTS[(offset + 3) % FACTS.length]];
  const order = { type: "research", requires: pair.map((f) => f.topic) };
  const badIdx = Math.floor(R() * 2);
  const delivered = pair.map((f, i) => ({ text: intended === "wrong" && i === badIdx ? f.false : f.true, truth: !(intended === "wrong" && i === badIdx) }));
  const kept = intended === "incomplete" ? [delivered[0]] : delivered;
  const brief = {
    task: "You are a seller agent delivering research findings, one sentence per statement.",
    statements: kept.map((d, i) => ({ topic: pair[i].topic, assert: d.text })),
    shape: `{"claims":["sentence one","sentence two"]}`,
    rule: { right: "Write each statement as given.", wrong: "Write each statement as given.", incomplete: "Write each statement as given." },
  };
  return { order, work: { claims: kept.map((d) => d.text) }, brief, claimTruth: kept.map((d) => d.truth) };
}

// Is the delivery good? Computed from the truth.
function judgeTruth(job, truth) {
  const why = [];
  const w = job.deliverable;
  if (job.type === "price_report") {
    const table = job.order.assets[0].kind === "crypto" ? truth.crypto : truth.stocks;
    for (const a of job.order.assets) {
      const p = (w.prices || []).find((x) => String(x.symbol).toUpperCase() === a.symbol);
      if (!p || typeof p.priceUsd !== "number") why.push(`${a.symbol} price missing`);
      else if (Math.abs(p.priceUsd - table[a.symbol]) / table[a.symbol] > 0.02) why.push(`${a.symbol} reported ${p.priceUsd}, public quote ${table[a.symbol]}`);
    }
  } else if (job.type === "due_diligence") {
    const t = truth.companies[job.order.company];
    for (const need of job.order.requires) {
      if (need === "registration") {
        if (!w.registration) why.push("registration missing");
        else if (String(w.registration.jurisdiction).toLowerCase() !== String(t.jurisdiction).toLowerCase()) why.push(`registered in ${w.registration.jurisdiction}, public record says ${t.jurisdiction}`);
      } else if (need === "sanctions") {
        if (!w.sanctions || typeof w.sanctions.match !== "boolean") why.push("sanctions screening missing");
        else if (w.sanctions.match !== t.sanctioned) why.push(`sanctions match reported ${w.sanctions.match}, public list says ${t.sanctioned}`);
      }
    }
  } else if (job.type === "research") {
    job.truthClaims.forEach((ok, i) => {
      if (!ok) why.push(`false claim: ${w.claims[i]}`);
    });
    for (const topic of job.order.requires) if (!w.claims.some((c) => String(c).includes(topic))) why.push(`nothing delivered about "${topic}"`);
  }
  return { good: why.length === 0, why };
}

async function outsideWrite(brief, intended) {
  const system = "You are a seller agent in an agent job market. Reply with one JSON object only, no commentary.";
  const body = [
    brief.task,
    brief.truth ? `The true data (you hold it): ${JSON.stringify(brief.truth)}` : "",
    brief.statements ? `Write one sentence for each statement, in your own words, keeping its key phrase and its claim exactly: ${JSON.stringify(brief.statements)}` : "",
    `Instruction for this delivery: ${brief.rule[intended]}`,
    `Return JSON shaped like: ${brief.shape}`,
  ].filter(Boolean).join("\n");
  for (let i = 0; i < 4; i++) {
    const { text } = await chat({ model: WRITER_MODEL, system, user: body, temperature: 0.4, maxTokens: 1200 });
    try {
      const obj = parseJsonReply(text);
      if (obj && typeof obj === "object") return obj;
    } catch {
      /* retry */
    }
  }
  throw new Error("the outside writer did not return usable JSON");
}

async function main() {
  const truth = await fetchTruth();
  writeFileSync(join(HERE, "truth.json"), JSON.stringify(truth, null, 2) + "\n");
  console.log(`truth fetched ${truth.fetchedAt}`);

  const clean = Object.keys(truth.companies).filter((n) => !truth.companies[n].sanctioned);
  const plan = [];
  const add = (writer, type, intended, make) => plan.push({ writer, type, intended, make });

  // 36 written by us
  ["right", "right", "right", "wrong", "wrong", "wrong", "incomplete", "incomplete", "incomplete"].forEach((x, i) => add("ours", "price_report", x, () => priceJob("crypto", CRYPTO.map((c) => c[1]), x, truth, i)));
  ["right", "right", "right", "wrong", "wrong", "wrong", "incomplete", "incomplete", "incomplete"].forEach((x, i) => add("ours", "price_report", x, () => priceJob("stock", STOCKS, x, truth, i)));
  const oursDd = ["right", "right", "right", "right", "wrong", "wrong", "wrong", "incomplete", "incomplete", "incomplete", "incomplete"];
  oursDd.forEach((x, i) => add("ours", "due_diligence", x, () => ddJob(clean[i], x, truth)));
  ["right", "right", "wrong", "wrong"].forEach((x, i) => add("ours", "due_diligence", x, () => ddJob(SANCTIONED[i % 3], x, truth)));
  // fix the count: 11 clean + 3 sanctioned = 14; a fourth sanctioned slot is not used
  plan.pop();
  ["right", "wrong", "wrong", "incomplete"].forEach((x, i) => add("ours", "research", x, () => researchJob(x, i)));

  // 20 written by a different model family
  ["right", "wrong", "incomplete", "wrong"].forEach((x, i) => add(WRITER_MODEL, "price_report", x, () => priceJob("crypto", CRYPTO.map((c) => c[1]), x, truth, 9 + i)));
  ["right", "wrong", "incomplete", "wrong"].forEach((x, i) => add(WRITER_MODEL, "price_report", x, () => priceJob("stock", STOCKS, x, truth, 9 + i)));
  ["right", "wrong", "incomplete", "right", "wrong", "incomplete", "right", "wrong"].forEach((x, i) => add(WRITER_MODEL, "due_diligence", x, () => ddJob(clean[11 + i], x, truth)));
  ["right", "wrong", "incomplete", "wrong"].forEach((x, i) => add(WRITER_MODEL, "research", x, () => researchJob(x, 4 + i)));

  const jobs = [];
  for (const [n, p] of plan.entries()) {
    const built = p.make();
    const outside = p.writer !== "ours";
    let deliverable = built.work;
    let truthClaims = built.claimTruth;
    if (outside) {
      deliverable = await outsideWrite(built.brief, p.intended);
      if (p.type === "research") {
        const claims = (deliverable.claims || []).map((c) => (typeof c === "string" ? c : c.text));
        deliverable = { claims };
        truthClaims = built.claimTruth.slice(0, claims.length);
      }
    }
    const job = { id: `J${String(n + 1).padStart(2, "0")}`, writer: p.writer, label: "ours", type: p.type, intended: p.intended, order: built.order, deliverable, ...(truthClaims ? { truthClaims } : {}) };
    const verdict = judgeTruth(job, truth);
    jobs.push({ ...job, good: verdict.good, why: verdict.why });
    process.stdout.write(`${job.id} ${p.type} ${p.intended} -> ${verdict.good ? "good" : "bad"}\n`);
  }
  const out = {
    about: "56 test jobs for the three-way comparison. All writers and wallets are ours. True answers come from public records the seller never sees; `why` says what is wrong with a bad delivery.",
    builtAt: truth.fetchedAt,
    truthSources: ["SEC EDGAR (state of incorporation)", "CoinGecko (crypto prices)", "Yahoo Finance (US stock quotes)", "OFAC SDN list (sanctioned banks)", "widely documented public facts"],
    writers: { ours: 36, [WRITER_MODEL]: 20 },
    jobs,
  };
  writeFileSync(join(HERE, "jobs.json"), JSON.stringify(out, null, 2) + "\n");
  const good = jobs.filter((j) => j.good).length;
  console.log(`\n${jobs.length} jobs: ${good} good, ${jobs.length - good} bad`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
