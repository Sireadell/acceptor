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
import { feeCheck, FEE_MODELS } from "./fees.js";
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
  const { receiptHash: _h, settlement: _s, receiptSignature: _sig, ...core } = receipt;
  return keccak256(toBytes(stableStringify(core)));
}

// EIP-191 signature by the judge wallet over the 32-byte receipt hash. The hash
// goes on chain as the settlement reason, so the signature ties the receipt to
// the judge, and the on-chain reason ties it to the money that moved.
export async function signReceipt(receipt, walletClient) {
  if (!walletClient?.signMessage || !walletClient.account) return receipt;
  const signature = await walletClient.signMessage({ message: { raw: receipt.receiptHash } });
  receipt.receiptSignature = { scheme: "EIP-191", signer: walletClient.account.address, signature, signedAt: new Date().toISOString() };
  return receipt;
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

// Which way the judge is paid on this job. Virtuals pays a share on approve only;
// our contract pays a flat fee when the job uses FLAT_FEE_HOOK.
export function feeModelFor(rail, job, flatHook = process.env.FLAT_FEE_HOOK) {
  if (rail === "own" && flatHook && job.hook && job.hook.toLowerCase() === flatHook.toLowerCase()) return FEE_MODELS.flat;
  return FEE_MODELS.percent;
}

// A funded job too small to pay for its own checks is declined at once: the
// judge rejects it before the seller works, so the buyer is refunded in full and
// the seller has lost nothing. Returns null when the job is worth judging.
export async function declineIfTooSmall(
  { rail, cfg, jobId, publicClient, walletClient },
  { dryRun = false, dir = RECEIPTS_DIR } = {}
) {
  const job = await readJob(publicClient, cfg, jobId);
  if (job.statusName !== "Funded") return null;
  const model = feeModelFor(rail, job);
  const budgetUsd = Number(job.budget) / 1e6;
  const fee = feeCheck({ budgetUsd, model });
  if (fee.ok) return null;

  const receipt = {
    version: 1,
    rail,
    chainId: await publicClient.getChainId(),
    contract: cfg.address,
    jobId: String(jobId),
    job: { client: job.client, provider: job.provider, evaluator: job.evaluator, budget: job.budget, paymentToken: job.paymentToken, expiredAt: job.expiredAt, statusAtJudging: job.statusName },
    verdict: "DECLINED",
    reason: fee.reason,
    fee: { model: model.name, ...fee },
    claims: [],
    costUsd: 0,
    spentUsd: 0,
    evidence: "none",
    judgedAt: new Date().toISOString(),
  };
  receipt.receiptHash = receiptHash(receipt);
  await signReceipt(receipt, walletClient);
  receipt.settlement = { action: "reject", state: dryRun ? "dry_run" : "pending", note: "Declined before work: the buyer is refunded in full." };
  mkdirSync(dir, { recursive: true });
  const path = receiptPath(rail, jobId, dir);
  writeFileSync(path, JSON.stringify(receipt, null, 2) + "\n");
  if (!dryRun) {
    if (!walletClient) throw new Error("JUDGE_KEY is not set, so the judge cannot sign the decline.");
    try {
      const sent = await sendSettlement(publicClient, walletClient, cfg, { action: "reject", jobId, reasonHash: receipt.receiptHash });
      receipt.settlement = { ...receipt.settlement, state: sent.status === "success" ? "settled" : "reverted", ...sent };
    } catch (err) {
      receipt.settlement = { ...receipt.settlement, state: "failed", note: err.shortMessage || err.message };
    }
    writeFileSync(path, JSON.stringify(receipt, null, 2) + "\n");
  }
  return { receipt, path };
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
  await signReceipt(receipt, walletClient);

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

// A held job with a valid seller appeal is decided again before any refund can
// be claimed. Returns null when there is nothing to do.
export async function reconsiderHeld(
  { rail, cfg, jobId, publicClient, walletClient },
  { checker, dryRun = false, dir = RECEIPTS_DIR, appealsDir, now } = {}
) {
  const { loadAppeal, validateAppeal, rejudgeWithAppeal } = await import("./appeal.js");
  const path = receiptPath(rail, jobId, dir);
  if (!existsSync(path)) return null;
  const held = JSON.parse(readFileSync(path, "utf8"));
  if (held.verdict !== "HOLD" || held.appeal || held.appealRefused) return null;
  const appeal = loadAppeal(rail, jobId, appealsDir);
  if (!appeal) return null;

  const valid = await validateAppeal(appeal, held, now ? { now } : {});
  if (!valid.ok) {
    held.appealRefused = { at: new Date().toISOString(), reason: valid.reason, signer: appeal.signer ?? null };
    writeFileSync(path, JSON.stringify(held, null, 2) + "\n");
    return { receipt: held, path, refused: valid.reason };
  }
  const job = await readJob(publicClient, cfg, jobId);
  if (job.statusName !== "Submitted") return null;

  const again = await rejudgeWithAppeal(held, appeal, { checker: checker || (await import("./telegraph-checker.js")).telegraphChecker() });
  const { settlement: _old, receiptHash: _h, ...rest } = held;
  const receipt = { ...rest, ...again, rejudgedAt: new Date().toISOString() };
  receipt.receiptHash = receiptHash(receipt);
  await signReceipt(receipt, walletClient);
  const action = receipt.verdict === "COMPLETE" ? "complete" : receipt.verdict === "REJECT" ? "reject" : null;
  receipt.settlement = action
    ? { action, state: dryRun ? "dry_run" : "pending", note: "Decided again after the seller's appeal." }
    : { action: "hold", state: "no_call", note: "Still held after the appeal. The buyer can claim a full refund once the job expires and the grace hour passes." };
  writeFileSync(path, JSON.stringify(receipt, null, 2) + "\n");
  if (action && !dryRun) {
    if (!walletClient) throw new Error("JUDGE_KEY is not set, so the judge cannot settle the appealed job.");
    try {
      const sent = await sendSettlement(publicClient, walletClient, cfg, { action, jobId, reasonHash: receipt.receiptHash });
      receipt.settlement = { ...receipt.settlement, state: sent.status === "success" ? "settled" : "reverted", ...sent };
    } catch (err) {
      receipt.settlement = { ...receipt.settlement, state: "failed", note: err.shortMessage || err.message };
    }
    writeFileSync(path, JSON.stringify(receipt, null, 2) + "\n");
  }
  return { receipt, path };
}
