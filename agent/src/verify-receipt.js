#!/usr/bin/env node
// Does this receipt match the money that moved?
//
//   node src/verify-receipt.js <receipt.json> <transaction link or hash> [--rpc URL]
//
// Prints MATCH or NO MATCH with the reason for each failed check. A MATCH means:
//   1. the receipt's content hashes to the hash it carries (not edited since),
//   2. that hash is the reason field of the settlement transaction,
//   3. the transaction succeeded, on this receipt's contract and job,
//      sent by the job's evaluator, and calls complete or reject as the verdict says,
//   4. the receipt's signature (EIP-191) recovers to the evaluator, when signed.
// Receipts settled before signing existed pass 1 to 3 and say "unsigned".

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createPublicClient, decodeFunctionData, http, parseAbi, recoverMessageAddress } from "viem";
import { baseSepolia } from "viem/chains";
import { receiptHash } from "./settle.js";

const ABI = parseAbi([
  "function complete(uint256 jobId, bytes32 reason, bytes optParams)",
  "function reject(uint256 jobId, bytes32 reason, bytes optParams)",
]);

export function txHashFrom(input) {
  const m = String(input).match(/0x[0-9a-fA-F]{64}/);
  return m ? m[0].toLowerCase() : null;
}

const lower = (s) => String(s ?? "").toLowerCase();

export async function verifyReceipt(receipt, txInput, { publicClient } = {}) {
  const problems = [];
  const notes = [];
  const txHash = txHashFrom(txInput);
  if (!txHash) return { match: false, problems: ["no transaction hash found in the link"], notes };

  // 1. the receipt is unchanged
  const recomputed = receiptHash(receipt);
  if (lower(recomputed) !== lower(receipt.receiptHash)) problems.push("the receipt was changed: its content no longer hashes to the hash it carries");

  // 2 and 3. the transaction
  const client = publicClient || createPublicClient({ chain: baseSepolia, transport: http(process.env.RPC_PUBLIC || "https://sepolia.base.org") });
  let tx;
  let txr;
  try {
    tx = await client.getTransaction({ hash: txHash });
    txr = await client.getTransactionReceipt({ hash: txHash });
  } catch (err) {
    problems.push(`transaction not found on the network: ${err.shortMessage || err.message}`);
    return { match: false, problems, notes, txHash };
  }
  if (txr.status !== "success") problems.push("the transaction reverted, no money moved");
  if (lower(tx.to) !== lower(receipt.contract)) problems.push(`the transaction went to ${tx.to}, not this receipt's contract ${receipt.contract}`);
  if (receipt.job?.evaluator && lower(tx.from) !== lower(receipt.job.evaluator)) problems.push(`the transaction was sent by ${tx.from}, not the job's judge ${receipt.job.evaluator}`);
  let call = null;
  try {
    call = decodeFunctionData({ abi: ABI, data: tx.input });
  } catch {
    problems.push("the transaction is not a complete or reject call");
  }
  if (call) {
    const [jobId, reason] = call.args;
    if (String(jobId) !== String(receipt.jobId)) problems.push(`the transaction settles job ${jobId}, the receipt is for job ${receipt.jobId}`);
    if (lower(reason) !== lower(receipt.receiptHash)) problems.push("the reason in the transaction is not this receipt's hash");
    const want = receipt.verdict === "COMPLETE" ? "complete" : receipt.verdict === "REJECT" || receipt.verdict === "DECLINED" ? "reject" : null;
    if (!want) problems.push(`a ${receipt.verdict} receipt does not settle on chain, no transaction should match it`);
    else if (call.functionName !== want) problems.push(`the receipt says ${receipt.verdict} but the transaction called ${call.functionName}`);
  }

  // 4. the signature
  const sig = receipt.receiptSignature;
  if (!sig) notes.push("unsigned receipt (settled before signing was added); hash and transaction still checked");
  else {
    try {
      const who = await recoverMessageAddress({ message: { raw: receipt.receiptHash }, signature: sig.signature });
      if (lower(who) !== lower(receipt.job?.evaluator)) problems.push(`the signature is from ${who}, not the job's judge ${receipt.job?.evaluator}`);
      else notes.push(`signed by the judge ${who}`);
    } catch {
      problems.push("the signature cannot be read");
    }
  }
  return { match: problems.length === 0, problems, notes, txHash, block: txr.blockNumber?.toString() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const rpc = argv.includes("--rpc") ? argv[argv.indexOf("--rpc") + 1] : null;
  const [file, tx] = argv.filter((a, i) => a !== "--rpc" && argv[i - 1] !== "--rpc");
  if (!file || !tx) {
    console.error("usage: node src/verify-receipt.js <receipt.json> <transaction link or hash> [--rpc URL]");
    process.exit(2);
  }
  const receipt = JSON.parse(readFileSync(file, "utf8"));
  const publicClient = rpc ? createPublicClient({ chain: baseSepolia, transport: http(rpc) }) : undefined;
  const r = await verifyReceipt(receipt, tx, { publicClient });
  console.log(r.match ? "MATCH" : "NO MATCH");
  for (const p of r.problems) console.log(`  - ${p}`);
  for (const n of r.notes) console.log(`  . ${n}`);
  if (r.match) console.log(`  job ${receipt.jobId} ${receipt.verdict}, transaction ${r.txHash}, block ${r.block}`);
  process.exit(r.match ? 0 : 1);
}
