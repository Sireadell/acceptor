// Settler: judge one submitted job and move the money.
//
// The order is the job's on-chain description (JSON, or plain text). The work
// itself is off chain; the job only holds its hash. We fetch the work by hash
// (agent/deliveries/<hash>.json|.txt, or DELIVERIES_URL/<hash>) and check that
// it hashes to what the seller submitted. Wrong hash or no file means HOLD.
//
// COMPLETE -> complete(jobId, receiptHash)   pays the seller
// REJECT   -> reject(jobId, receiptHash)     refunds the buyer
// HOLD     -> no call; the job expires and the buyer can claim a refund
// The receipt JSON is written to agent/receipts/<rail>-<jobId>.json before any
// money moves, and receiptHash (keccak256 of it) goes on chain.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, toBytes } from "viem";
import { judgeJob } from "./judge.js";
import { readJob, sendSettlement } from "./chain.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const RECEIPTS_DIR = process.env.RECEIPTS_DIR || join(HERE, "..", "receipts");
export const DELIVERIES_DIR = process.env.DELIVERIES_DIR || join(HERE, "..", "deliveries");

export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => v[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export function receiptHash(receipt) {
  const { receiptHash: _h, settlement: _s, ...core } = receipt;
  return keccak256(toBytes(stableStringify(core)));
}

export function receiptPath(rail, jobId, dir = RECEIPTS_DIR) {
  return join(dir, `${rail}-${jobId}.json`);
}

export function parseOrder(description) {
  try {
    const o = JSON.parse(description);
    if (o && typeof o === "object") return o;
  } catch {
    /* plain text order */
  }
  return { type: "text", text: description };
}

// Saves work under its hash; returns the hash the seller submits on chain.
export function storeDeliverable(content, dir = DELIVERIES_DIR) {
  const text = typeof content === "string" ? content : JSON.stringify(content);
  const hash = keccak256(toBytes(text));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${hash}.json`), text);
  return hash;
}

export async function resolveDeliverable(hash, { dir = DELIVERIES_DIR, baseUrl = process.env.DELIVERIES_URL } = {}) {
  let text = null;
  let from = null;
  for (const ext of ["json", "txt"]) {
    const p = join(dir, `${hash}.${ext}`);
    if (existsSync(p)) {
      text = readFileSync(p, "utf8");
      from = `file:${hash}.${ext}`;
      break;
    }
  }
  if (text === null && baseUrl) {
    try {
      const res = await fetch(`${baseUrl.replace(/\/$/, "")}/${hash}`);
      if (res.ok) {
        text = await res.text();
        from = "url";
      }
    } catch {
      /* not found below */
    }
  }
  if (text === null) return { integrity: "not_found", deliverable: null, from: null };
  if (keccak256(toBytes(text)).toLowerCase() !== String(hash).toLowerCase()) {
    return { integrity: "mismatch", deliverable: null, from };
  }
  let deliverable = text;
  try {
    deliverable = JSON.parse(text);
  } catch {
    /* free text work */
  }
  return { integrity: "match", deliverable, from };
}

function heldForIntegrity(integrity) {
  return {
    verdict: "HOLD",
    reason:
      integrity === "mismatch"
        ? "Held: the delivered file does not match the hash the seller submitted on chain."
        : "Held: the delivered work could not be found for the hash the seller submitted.",
    claims: [],
    costUsd: 0,
    spentUsd: 0,
    evidence: "none",
  };
}

export async function settleJob(
  { rail, cfg, jobId, deliverableHash, publicClient, walletClient },
  { checkers = [], judgeOptions = {}, dryRun = false, dir = RECEIPTS_DIR } = {}
) {
  const job = await readJob(publicClient, cfg, jobId);
  const order = parseOrder(job.description);
  const found = await resolveDeliverable(deliverableHash);

  const result =
    found.integrity === "match"
      ? await judgeJob({ jobId, rail, order, deliverable: found.deliverable }, { checkers, ...judgeOptions })
      : { jobId: String(jobId), rail, order, deliverable: null, judgedAt: new Date().toISOString(), ...heldForIntegrity(found.integrity) };

  const chainId = await publicClient.getChainId();
  const receipt = {
    version: 1,
    rail,
    chainId,
    contract: cfg.address,
    jobId: String(jobId),
    job: {
      client: job.client,
      provider: job.provider,
      evaluator: job.evaluator,
      budget: job.budget,
      paymentToken: job.paymentToken,
      expiredAt: job.expiredAt,
      statusAtJudging: job.statusName,
    },
    deliverableHash,
    deliverableIntegrity: found.integrity,
    ...result,
  };
  receipt.receiptHash = receiptHash(receipt);

  const action = receipt.verdict === "COMPLETE" ? "complete" : receipt.verdict === "REJECT" ? "reject" : null;
  receipt.settlement = action
    ? { action, state: dryRun ? "dry_run" : "pending" }
    : {
        action: "hold",
        state: "no_call",
        note: `Left unsettled on purpose. The job expires at ${new Date(job.expiredAt * 1000).toISOString()}, then after the contract's 1-hour judging grace period the buyer can claim a full refund.`,
      };

  mkdirSync(dir, { recursive: true });
  const path = receiptPath(rail, jobId, dir);
  writeFileSync(path, JSON.stringify(receipt, null, 2) + "\n");

  if (action && !dryRun) {
    if (!walletClient) throw new Error("JUDGE_KEY is not set, so the judge cannot sign complete/reject.");
    try {
      const sent = await sendSettlement(publicClient, walletClient, cfg, { action, jobId, reasonHash: receipt.receiptHash });
      receipt.settlement = { action, state: sent.status === "success" ? "settled" : "reverted", ...sent };
    } catch (err) {
      receipt.settlement = { action, state: "failed", note: err.shortMessage || err.message };
    }
    writeFileSync(path, JSON.stringify(receipt, null, 2) + "\n");
  }
  return { receipt, path };
}
