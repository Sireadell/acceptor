#!/usr/bin/env node
// Watcher: finds submitted jobs that name our judge as evaluator and settles
// each one once. Run:
//   node agent/src/watch.js --rail virtuals [--once] [--from-block N] [--dry-run]
// Env: RPC_URL (default http://127.0.0.1:8546), JUDGE_KEY (judge wallet key),
//      OWN_JOB_CONTRACT (for --rail own), TELEGRAPH_LIVE=1 to buy live checks.
// A job that already has a receipt file is skipped, so restarts are safe.

import { existsSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { clients, railConfig, findSubmitted, findFunded, readJob } from "./chain.js";
import { settleJob, receiptPath, declineIfTooSmall, reconsiderHeld } from "./settle.js";
import { APPEALS_DIR } from "./appeal.js";

function args(argv) {
  const out = { rail: "virtuals", once: false, dryRun: false, fromBlock: null, intervalMs: 4000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--rail") out.rail = argv[++i];
    else if (a === "--once") out.once = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--from-block") out.fromBlock = BigInt(argv[++i]);
    else if (a === "--interval") out.intervalMs = Number(argv[++i]) * 1000;
  }
  return out;
}

const fmt = (units) => (Number(units) / 1e6).toFixed(2);

export async function scanOnce({ rail, cfg, publicClient, walletClient, judge, fromBlock, toBlock, dryRun, checkers, log = console.log }) {
  const declined = [];
  for (const f of await findFunded(publicClient, cfg, { fromBlock, toBlock })) {
    if (existsSync(receiptPath(rail, f.jobId))) continue;
    const job = await readJob(publicClient, cfg, f.jobId);
    if (job.evaluator.toLowerCase() !== judge.toLowerCase()) continue;
    const out = await declineIfTooSmall({ rail, cfg, jobId: f.jobId, publicClient, walletClient }, { dryRun });
    if (!out) continue;
    log(`job ${f.jobId}: DECLINED | ${out.receipt.reason}`);
    log(`job ${f.jobId}: settlement reject ${out.receipt.settlement.state}${out.receipt.settlement.tx ? ` ${out.receipt.settlement.tx}` : ""}`);
    declined.push(out.receipt);
  }

  const submitted = await findSubmitted(publicClient, cfg, { fromBlock, toBlock });
  const settled = [];
  for (const s of submitted) {
    if (existsSync(receiptPath(rail, s.jobId))) continue;
    const job = await readJob(publicClient, cfg, s.jobId);
    if (job.evaluator.toLowerCase() !== judge.toLowerCase()) continue;
    if (job.statusName !== "Submitted") continue;
    log(`job ${s.jobId}: judging (budget ${fmt(job.budget)} USDC)`);
    const { receipt, path } = await settleJob(
      { rail, cfg, jobId: s.jobId, deliverableHash: s.deliverable, publicClient, walletClient },
      { checkers, dryRun }
    );
    const cost = `checks ${receipt.costUsd.toFixed(2)} USD (${receipt.evidence}, spent ${receipt.spentUsd.toFixed(2)})`;
    log(`job ${s.jobId}: ${receipt.verdict} | ${receipt.reason}`);
    log(`job ${s.jobId}: ${cost}; settlement ${receipt.settlement.action} ${receipt.settlement.state}${receipt.settlement.tx ? ` ${receipt.settlement.tx}` : ""}`);
    log(`job ${s.jobId}: receipt ${path}`);
    settled.push(receipt);
  }
  // Seller appeals on held jobs, decided before any refund can be claimed.
  const appealed = [];
  const files = existsSync(APPEALS_DIR) ? readdirSync(APPEALS_DIR).filter((f) => f.startsWith(`${rail}-`) && f.endsWith(".json")) : [];
  for (const f of files) {
    const jobId = f.slice(rail.length + 1, -5);
    const out = await reconsiderHeld({ rail, cfg, jobId, publicClient, walletClient }, { dryRun, checker: checkers.find((c) => c.name === "telegraph") });
    if (!out) continue;
    if (out.refused) {
      log(`job ${jobId}: appeal refused | ${out.refused}`);
      continue;
    }
    log(`job ${jobId}: after appeal ${out.receipt.verdict} | ${out.receipt.reason}`);
    log(`job ${jobId}: settlement ${out.receipt.settlement.action} ${out.receipt.settlement.state}${out.receipt.settlement.tx ? ` ${out.receipt.settlement.tx}` : ""}`);
    appealed.push(out.receipt);
  }
  return [...declined, ...settled, ...appealed];
}

export async function main(argv = process.argv.slice(2), { checkers = [] } = {}) {
  const opt = args(argv);
  const cfg = railConfig(opt.rail);
  const { publicClient, walletClient } = clients();
  if (!walletClient && !opt.dryRun) throw new Error("Set JUDGE_KEY (the judge wallet) or pass --dry-run.");
  const judge = walletClient ? walletClient.account.address : process.env.JUDGE_ADDR;
  if (!judge) throw new Error("Set JUDGE_KEY or JUDGE_ADDR so the watcher knows which jobs are ours.");

  const live = process.env.TELEGRAPH_LIVE === "1";
  console.log(`watching ${opt.rail} jobs at ${cfg.address} for judge ${judge}; Telegraph checks: ${live ? "LIVE (paid)" : "recorded (free)"}`);

  let from = opt.fromBlock ?? (await publicClient.getBlockNumber()) - 1000n;
  if (from < 0n) from = 0n;
  for (;;) {
    const to = await publicClient.getBlockNumber();
    if (to >= from) {
      await scanOnce({ rail: opt.rail, cfg, publicClient, walletClient, judge, fromBlock: from, toBlock: to, dryRun: opt.dryRun, checkers });
      from = to + 1n;
    }
    if (opt.once) return;
    await new Promise((r) => setTimeout(r, opt.intervalMs));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((err) => {
    console.error(`watcher stopped: ${err.shortMessage || err.message}`);
    process.exit(1);
  });
}
