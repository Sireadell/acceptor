#!/usr/bin/env node
// Appeal window for held jobs. A HOLD moves no money, and the job contract will
// not refund the buyer until one hour after the job expires. That hour, and the
// time before expiry, is the seller's window to point at evidence.
//
// An appeal is signed by the seller's wallet (EIP-191), so only the job's seller
// can appeal. It names a public source for each claim the judge could not
// settle. For each one, Acceptor buys one Telegraph check of that source, then
// decides again with the same rule: COMPLETE pays the seller, REJECT refunds the
// buyer, still unsettled stays HOLD. One appeal per job.
//
// An appeal cannot add work: a part the seller never delivered stays missing.
//
//   node src/appeal.js --rail own --job 3 --claim registration=https://... [--claim id=url]
//     (signs with SELLER_KEY and saves the appeal for the judge to pick up)

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { keccak256, toBytes, verifyMessage } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { stableStringify } from "./settle.js";
import { claimStatus, decide } from "./verdict.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const APPEALS_DIR = process.env.APPEALS_DIR || join(HERE, "..", "appeals");

// The contract's judging grace period after expiry, and a safety margin so the
// judge settles before a refund can be claimed.
export const GRACE_SECONDS = 3600;
export const MARGIN_SECONDS = 300;
const OPEN = new Set(["unchecked", "partial"]);

export function evidenceHash(evidence) {
  return keccak256(toBytes(stableStringify(evidence)));
}

export function appealMessage({ rail, chainId, contract, jobId, evidence }) {
  return [
    "Acceptor appeal",
    `rail: ${rail}`,
    `chain: ${chainId}`,
    `contract: ${String(contract).toLowerCase()}`,
    `job: ${jobId}`,
    `evidence: ${evidenceHash(evidence)}`,
  ].join("\n");
}

// evidence: { "<claim id>": { source: "https://...", note?: "..." } }
export async function signAppeal(account, { rail, chainId, contract, jobId, evidence }) {
  const message = appealMessage({ rail, chainId, contract, jobId, evidence });
  const signature = await account.signMessage({ message });
  return { rail, chainId, contract, jobId: String(jobId), evidence, evidenceHash: evidenceHash(evidence), signer: account.address, signature, at: new Date().toISOString() };
}

export function appealPath(rail, jobId, dir = APPEALS_DIR) {
  return join(dir, `${rail}-${jobId}.json`);
}

export function saveAppeal(appeal, dir = APPEALS_DIR) {
  mkdirSync(dir, { recursive: true });
  const p = appealPath(appeal.rail, appeal.jobId, dir);
  if (existsSync(p)) throw new Error(`An appeal for ${appeal.rail} job ${appeal.jobId} already exists. One appeal per job.`);
  writeFileSync(p, JSON.stringify(appeal, null, 2) + "\n");
  return p;
}

export function loadAppeal(rail, jobId, dir = APPEALS_DIR) {
  const p = appealPath(rail, jobId, dir);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}

// Checks the appeal against the held receipt: right job, signed by the seller,
// inside the window, and only for claims that are open. Returns { ok, reason }.
export async function validateAppeal(appeal, receipt, { now = Math.floor(Date.now() / 1000) } = {}) {
  if (!appeal || !receipt) return { ok: false, reason: "no appeal or no held receipt" };
  if (receipt.verdict !== "HOLD") return { ok: false, reason: `the job was ${receipt.verdict}, only held jobs can be appealed` };
  if (receipt.appeal) return { ok: false, reason: "this job was already appealed once" };
  if (String(appeal.jobId) !== String(receipt.jobId) || appeal.rail !== receipt.rail) return { ok: false, reason: "the appeal is for another job" };
  if (String(appeal.contract).toLowerCase() !== String(receipt.contract).toLowerCase() || Number(appeal.chainId) !== Number(receipt.chainId)) {
    return { ok: false, reason: "the appeal is for another contract" };
  }
  const closes = Number(receipt.job.expiredAt) + GRACE_SECONDS - MARGIN_SECONDS;
  if (now > closes) return { ok: false, reason: `the appeal window closed at ${new Date(closes * 1000).toISOString()}` };
  let valid = false;
  try {
    valid = await verifyMessage({ address: receipt.job.provider, message: appealMessage(appeal), signature: appeal.signature });
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "the appeal is not signed by this job's seller" };
  const open = new Set((receipt.claims || []).filter((c) => c.required && OPEN.has(c.status)).map((c) => c.id));
  const named = Object.keys(appeal.evidence || {});
  if (!named.length) return { ok: false, reason: "the appeal names no evidence" };
  const notOpen = named.filter((id) => !open.has(id));
  if (notOpen.length) return { ok: false, reason: `evidence given for claims that are not open: ${notOpen.join(", ")}` };
  for (const id of named) {
    const src = String(appeal.evidence[id]?.source || "");
    if (!/^https:\/\/[^\s]+$/.test(src)) return { ok: false, reason: `claim ${id}: the source must be one https link` };
  }
  return { ok: true, closesAt: closes };
}

// Re-decide a held job with the seller's evidence. Each named claim gets one
// bought check of the source; the rest of the receipt is kept as it was.
export async function rejudgeWithAppeal(receipt, appeal, { checker }) {
  const claims = [];
  let costUsd = 0;
  for (const c of receipt.claims) {
    const ev = appeal.evidence[c.id];
    if (!ev) {
      claims.push(c);
      continue;
    }
    const probe = { id: `${c.id}:evidence`, text: c.text, subject: c.text, required: true, kind: "evidence", expected: { source: ev.source } };
    let check;
    try {
      check = await checker.check(probe);
    } catch (err) {
      check = { source: checker.name, priceUsd: 0, supports: null, receipt: { error: "CHECKER_FAILED", note: err.message } };
    }
    const tagged = {
      source: check.source || checker.name,
      intent: check.intent ?? null,
      priceUsd: typeof check.priceUsd === "number" ? check.priceUsd : 0,
      answer: check.answer ?? null,
      supports: check.supports === true || check.supports === false ? check.supports : null,
      receipt: check.receipt ?? null,
      appealEvidence: { source: ev.source, note: ev.note ?? null },
    };
    costUsd += tagged.priceUsd;
    const next = { ...c, checks: [...(c.checks || []), tagged] };
    next.status = claimStatus(next);
    claims.push(next);
  }
  const { verdict, reason } = decide(claims);
  return {
    verdict,
    reason,
    claims,
    costUsd: Number(((receipt.costUsd || 0) + costUsd).toFixed(6)),
    appeal: { signer: appeal.signer, signature: appeal.signature, evidenceHash: appeal.evidenceHash, evidence: appeal.evidence, at: appeal.at, before: { verdict: receipt.verdict, reason: receipt.reason }, addedCostUsd: Number(costUsd.toFixed(6)) },
  };
}

function args(argv) {
  const out = { rail: "own", job: null, claims: {} };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--rail") out.rail = argv[++i];
    else if (argv[i] === "--job") out.job = argv[++i];
    else if (argv[i] === "--claim") {
      const [id, ...rest] = argv[++i].split("=");
      out.claims[id] = { source: rest.join("=") };
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = args(process.argv.slice(2));
  const key = process.env.SELLER_KEY;
  if (!a.job || !Object.keys(a.claims).length || !key) {
    console.error("usage: SELLER_KEY=... node src/appeal.js --rail own --job 3 --claim <claim id>=<https link>");
    process.exit(2);
  }
  const { RECEIPTS_DIR, receiptPath } = await import("./settle.js");
  const p = receiptPath(a.rail, a.job, RECEIPTS_DIR);
  if (!existsSync(p)) throw new Error(`No receipt for ${a.rail} job ${a.job}.`);
  const receipt = JSON.parse(readFileSync(p, "utf8"));
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  const appeal = await signAppeal(account, { rail: a.rail, chainId: receipt.chainId, contract: receipt.contract, jobId: a.job, evidence: a.claims });
  const check = await validateAppeal(appeal, receipt);
  if (!check.ok) {
    console.error(`Appeal not filed: ${check.reason}`);
    process.exit(1);
  }
  console.log(`Appeal filed: ${saveAppeal(appeal)} (window closes ${new Date(check.closesAt * 1000).toISOString()})`);
}
