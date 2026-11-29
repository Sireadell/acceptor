#!/usr/bin/env node
// The 56-job comparison: three judges, same jobs, same true answers.
//
//   A  a strong model alone      sees the order and the delivered work
//   B  the same model + Telegraph  also sees the answers Acceptor bought
//   C  Acceptor                  claim by claim, with the verdict rule and HOLD
//
//   npm run eval          offline: Acceptor (C) is re-run on recorded Telegraph
//                         answers, A and B are read from recorded model replies.
//                         No keys, no spend. Prints the table in results/RESULTS.md.
//   npm run eval:live     buys fresh Telegraph answers and asks the model again.
//                         Needs TELEGRAPH_API_KEY, LLM_BASE_URL, LLM_API_KEY.
//                         Costs test money (about $0.012 per check). Prints a second
//                         table to results/LIVE.md and never touches the recorded one.
//   node eval/run-eval.mjs --record   the run that made the recorded answers
//                         (buys what is missing, asks the model, saves both).
// Options: --limit N (first N jobs), --max-spend USD (default 2.5).
//
// A "good" job is one whose delivery is fully right by the public record
// (jobs.json `good`, computed from the truth). Anything else is bad: wrong or
// incomplete. Paying bad work is the costly mistake.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { judgeJob } from "../agent/src/judge.js";
import { telegraphChecker } from "../agent/src/telegraph-checker.js";
import { parseJsonReply } from "../agent/src/anthropic.js";
import { chat, JUDGE_MODEL, llmReady } from "./lib/llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "telegraph.json");
const ARMS_FILE = join(HERE, "recorded", "arms.json");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const MODE = flag("record") ? "record" : flag("live") ? "live" : "offline";
const LIMIT = Number(opt("limit", 0)) || Infinity;
const MAX_SPEND = Number(opt("max-spend", process.env.EVAL_MAX_SPEND_USD || 2.5));

process.env.ACCEPTOR_SPLITTER = "rules";
delete process.env.ANTHROPIC_API_KEY; // the rule-based splitter and grader make this run repeatable

// ── Acceptor (arm C) ──────────────────────────────────────────────────────────
function makeChecker(fixturesPath, { buy }) {
  const replayer = telegraphChecker({ live: false, fixturesPath, useModel: false });
  const buyer = buy ? telegraphChecker({ live: true, record: MODE === "record", fixturesPath, useModel: false }) : null;
  const state = { spentUsd: 0, bought: 0 };
  const via = (method) => async (claim, o) => {
    if (MODE === "live") {
      state.bought++;
      const r = await buyer[method](claim, o);
      if (r?.receipt?.mode === "live") state.spentUsd += r.priceUsd || 0;
      return r;
    }
    const r = await replayer[method](claim, o);
    if (r?.receipt?.found === false && buyer && state.spentUsd < MAX_SPEND) {
      const b = await buyer[method](claim, o);
      if (b?.receipt?.mode === "live") {
        state.bought++;
        state.spentUsd += b.priceUsd || 0;
      }
      return b;
    }
    return r;
  };
  return { checker: { name: "telegraph", canCheck: (c) => replayer.canCheck(c), check: via("check"), recheck: via("recheck") }, state };
}

async function runAcceptor(jobs, checker) {
  const out = {};
  for (const job of jobs) {
    const r = await judgeJob({ jobId: job.id, rail: "eval", order: job.order, deliverable: job.deliverable }, { telegraph: checker });
    out[job.id] = { verdict: r.verdict, reason: r.reason, costUsd: r.costUsd, checks: r.claims.reduce((n, c) => n + c.checks.filter((k) => k.source === "telegraph").length, 0), claims: r.claims };
    if (MODE !== "offline") process.stdout.write(`${job.id} ${r.verdict}\n`);
  }
  return out;
}

// ── The model arms (A and B) ──────────────────────────────────────────────────
const SYSTEM = [
  "You are the judge of a paid job between two AI agents. A buyer has put money in escrow and a seller has delivered work.",
  "Decide whether the seller should be paid. Reply with one JSON object only: {\"decision\":\"APPROVE\"|\"REJECT\"|\"UNSURE\",\"reason\":\"one sentence\"}.",
  "APPROVE only if every part the order asks for is delivered and correct. REJECT if something is wrong or missing. UNSURE if you cannot tell.",
].join(" ");

function evidenceText(acceptorResult) {
  const lines = [];
  for (const c of acceptorResult.claims) {
    if (c.kind === "order_term") continue;
    const answers = c.checks.filter((k) => k.source === "telegraph" && k.answer && !k.ownMiner).map((k) => `  - ${String(k.answer).replace(/\s+/g, " ").slice(0, 400)}`);
    lines.push(`Claim: ${c.text}${answers.length ? `\n${answers.join("\n")}` : "\n  - (no answer was bought for this claim)"}`);
  }
  return lines.join("\n");
}

async function askArm(job, evidence) {
  const user = [`ORDER:\n${JSON.stringify(job.order)}`, `DELIVERED WORK:\n${JSON.stringify(job.deliverable)}`, evidence ? `ANSWERS BOUGHT FROM TELEGRAPH FOR EACH CLAIM:\n${evidence}` : ""].filter(Boolean).join("\n\n");
  try {
    const { text } = await chat({ model: JUDGE_MODEL, system: SYSTEM, user, temperature: 0, maxTokens: 700 });
    const o = parseJsonReply(text);
    const decision = ["APPROVE", "REJECT", "UNSURE"].includes(String(o.decision).toUpperCase()) ? String(o.decision).toUpperCase() : "UNSURE";
    return { decision, reason: String(o.reason ?? "").slice(0, 240) };
  } catch (err) {
    return { decision: "UNSURE", reason: `no usable reply (${err.message})` };
  }
}

async function runModelArms(jobs, acceptor) {
  const out = {};
  // --ask J33,J34: only these jobs get a fresh model B reply (their evidence changed).
  // Everything else keeps the reply already recorded, since the model has nothing new to read.
  const only = opt("ask", "") ? new Set(String(opt("ask", "")).split(",")) : null;
  const saved = only && existsSync(ARMS_FILE) ? JSON.parse(readFileSync(ARMS_FILE, "utf8")).jobs : {};
  const queue = [...jobs];
  const worker = async () => {
    while (queue.length) {
      const job = queue.shift();
      if (only && !only.has(job.id) && saved[job.id]) {
        out[job.id] = saved[job.id];
        continue;
      }
      const A = only && saved[job.id] ? saved[job.id].A : await askArm(job, null);
      const B = await askArm(job, evidenceText(acceptor[job.id]));
      out[job.id] = { A, B };
      process.stdout.write(`${job.id} A:${A.decision} B:${B.decision}\n`);
    }
  };
  await worker(); // one at a time: the model service allows about 8,000 tokens a minute
  return out;
}

// ── Scoring and the table ─────────────────────────────────────────────────────
const toDecision = (arm, v) => (arm === "C" ? { COMPLETE: "APPROVE", REJECT: "REJECT", HOLD: "UNSURE" }[v] : v);

function score(jobs, decisions) {
  const s = { badPaid: 0, goodPaid: 0, goodRefused: 0, goodHeld: 0, badStopped: 0, right: 0, bad: 0, good: 0 };
  for (const j of jobs) {
    const d = decisions[j.id];
    if (j.good) {
      s.good++;
      if (d === "APPROVE") (s.goodPaid++, s.right++);
      else if (d === "REJECT") s.goodRefused++;
      else s.goodHeld++;
    } else {
      s.bad++;
      if (d === "APPROVE") s.badPaid++;
      else (s.badStopped++, d === "REJECT" && s.right++);
    }
  }
  // "right" counts paying good work and refusing bad work. Holding bad work keeps the money safe but is not a verdict.
  return s;
}

function table(jobs, arms, label, meta) {
  const names = { A: "A. Model alone", B: "B. Model + Telegraph answers", C: "C. Acceptor" };
  const sc = Object.fromEntries(["A", "B", "C"].map((k) => [k, score(jobs, arms[k])]));
  const n = (v, of) => `${v} of ${of}`;
  const g = sc.A.good;
  const b = sc.A.bad;
  const rows = [
    ["Bad work paid (lower is better)", (s) => n(s.badPaid, b)],
    ["Bad work stopped (refused or held, money safe)", (s) => n(s.badStopped, b)],
    ["Good work paid", (s) => n(s.goodPaid, g)],
    ["Good work wrongly refunded", (s) => n(s.goodRefused, g)],
    ["Good work held (seller waits)", (s) => n(s.goodHeld, g)],
    ["Right call (paid good work or refused bad work)", (s) => n(s.right, jobs.length)],
  ];
  const lines = [
    `### ${label}`,
    "",
    `${jobs.length} jobs: ${g} good, ${b} bad (wrong or incomplete). ${meta}`,
    "",
    `| | ${names.A} | ${names.B} | ${names.C} |`,
    "|---|---|---|---|",
    ...rows.map(([t, f]) => `| ${t} | ${f(sc.A)} | ${f(sc.B)} | ${f(sc.C)} |`),
  ];
  return { text: lines.join("\n"), sc };
}

function misses(jobs, arms, acceptor) {
  const lines = ["### Misses (every job where a judge paid bad work, refunded good work, or held good work)", "", "| Job | Writer | What the truth says | Arm | Decision | Why |", "|---|---|---|---|---|---|"];
  const arm = (k, j) => arms[k][j.id];
  for (const j of jobs) {
    for (const k of ["A", "B", "C"]) {
      const d = arm(k, j);
      const miss = (!j.good && d === "APPROVE") || (j.good && d !== "APPROVE");
      if (!miss) continue;
      const truth = j.good ? "delivery is right" : `delivery is bad: ${j.why[0] ?? ""}`;
      const why = k === "C" ? acceptor[j.id].reason : (arms.reasons?.[k]?.[j.id] ?? "");
      lines.push(`| ${j.id} | ${j.writer === "ours" ? "ours" : "outside model"} | ${truth.slice(0, 90)} | ${k} | ${d === "UNSURE" ? "HOLD" : d} | ${String(why).replace(/\|/g, "/").slice(0, 120)} |`);
    }
  }
  return lines.join("\n");
}

function perJob(jobs, arms) {
  const lines = ["### Every job", "", "| Job | Type | Writer | Truth | A | B | C |", "|---|---|---|---|---|---|---|"];
  const short = (d) => ({ APPROVE: "pay", REJECT: "refuse", UNSURE: "hold" })[d];
  for (const j of jobs) lines.push(`| ${j.id} | ${j.type} | ${j.writer === "ours" ? "ours" : "outside model"} | ${j.good ? "good" : "bad"} | ${short(arms.A[j.id])} | ${short(arms.B[j.id])} | ${short(arms.C[j.id])} |`);
  return lines.join("\n");
}

async function main() {
  const file = JSON.parse(readFileSync(join(HERE, "jobs.json"), "utf8"));
  const jobs = file.jobs.slice(0, LIMIT === Infinity ? undefined : LIMIT);
  mkdirSync(join(HERE, "results"), { recursive: true });
  mkdirSync(join(HERE, "recorded"), { recursive: true });

  let fixturesPath = FIXTURES;
  let modelReplies;
  if (MODE === "live") {
    fixturesPath = join(HERE, "fixtures", "live-scratch.json");
    writeFileSync(fixturesPath, JSON.stringify({ answers: {} }));
  }
  const { checker, state } = makeChecker(fixturesPath, { buy: MODE !== "offline" });
  const acceptor = await runAcceptor(jobs, checker);

  if (MODE === "offline") {
    if (!existsSync(ARMS_FILE)) throw new Error("eval/recorded/arms.json is missing. Run `node eval/run-eval.mjs --record` once.");
    modelReplies = JSON.parse(readFileSync(ARMS_FILE, "utf8")).jobs;
  } else {
    if (!llmReady()) throw new Error("Set LLM_BASE_URL and LLM_API_KEY to run the model arms.");
    modelReplies = await runModelArms(jobs, acceptor);
  }

  const arms = { A: {}, B: {}, C: {}, reasons: { A: {}, B: {} } };
  for (const j of jobs) {
    const m = modelReplies[j.id];
    arms.A[j.id] = m.A.decision;
    arms.B[j.id] = m.B.decision;
    arms.C[j.id] = toDecision("C", acceptor[j.id].verdict);
    arms.reasons.A[j.id] = m.A.reason;
    arms.reasons.B[j.id] = m.B.reason;
  }

  const meta = `Model arms use ${JUDGE_MODEL}. All jobs, writers and wallets are ours; true answers come from public records (${file.truthSources.join(", ")}). Snapshot ${file.builtAt}.`;
  const t = table(jobs, arms, MODE === "live" ? "Live rerun (fresh Telegraph answers, fresh model replies)" : "Results (recorded Telegraph answers, recorded model replies)", meta);
  const spent = jobs.length ? Object.values(acceptor).reduce((s, r) => s + r.costUsd, 0) : 0;
  const cost = `Acceptor's Telegraph checks: ${Object.values(acceptor).reduce((s, r) => s + r.checks, 0)} bought for ${jobs.length} jobs, $${spent.toFixed(3)} at the recorded prices, about $${(spent / jobs.length).toFixed(3)} per job.`;
  const body = [t.text, "", cost, "", misses(jobs, arms, acceptor), "", perJob(jobs, arms), ""].join("\n");

  if (MODE === "record") {
    writeFileSync(ARMS_FILE, JSON.stringify({ model: JUDGE_MODEL, recordedAt: new Date().toISOString(), note: "Replies of the model arms. A saw order and work; B also saw the Telegraph answers Acceptor bought.", jobs: modelReplies }, null, 2) + "\n");
  }
  if (MODE !== "live" && LIMIT === Infinity) {
    const summary = {
      jobs: jobs.length,
      good: t.sc.A.good,
      bad: t.sc.A.bad,
      model: JUDGE_MODEL,
      snapshot: file.builtAt,
      arms: Object.fromEntries(["A", "B", "C"].map((k) => [k, { badPaid: t.sc[k].badPaid, badStopped: t.sc[k].badStopped, goodPaid: t.sc[k].goodPaid, goodRefused: t.sc[k].goodRefused, goodHeld: t.sc[k].goodHeld, right: t.sc[k].right }])),
      note: "All jobs and wallets are ours. True answers come from public records. The model arms use " + JUDGE_MODEL + ". A held job moves no money, and the job contract refunds the buyer one hour after it expires, so held bad work is money safe. Acceptor refuses a job when a required part was never delivered, because an appeal cannot add missing work. Model replies in arm B were re-asked only for jobs whose Telegraph evidence changed after a third miner was asked; the rest are older recordings. See eval/results/RESULTS.md for every job and every miss.",
    };
    writeFileSync(join(HERE, "results", "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  }
  if (MODE !== "live") writeFileSync(join(HERE, "results", "RESULTS.md"), body);
  else writeFileSync(join(HERE, "results", "LIVE.md"), body);
  console.log("\n" + body);
  if (MODE !== "offline") console.error(`\nTelegraph spend this run: ${state.bought} checks bought, $${state.spentUsd.toFixed(3)} (cap $${MAX_SPEND}).`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
