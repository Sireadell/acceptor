#!/usr/bin/env node
// Adds the judge's EIP-191 signature to a receipt file that was settled before
// signing existed. The on-chain reason already carries the receipt hash, so this
// only adds who vouches for it. The signature is dated; it was not signed at
// settlement time, and the receipt says so.
//   JUDGE_KEY=... node src/sign-receipt.js <receipt.json>
import { readFileSync, writeFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { receiptHash } from "./settle.js";

const file = process.argv[2];
const key = process.env.JUDGE_KEY;
if (!file || !key) {
  console.error("usage: JUDGE_KEY=... node src/sign-receipt.js <receipt.json>");
  process.exit(2);
}
const receipt = JSON.parse(readFileSync(file, "utf8"));
if (receiptHash(receipt) !== receipt.receiptHash) throw new Error("receipt content does not match its hash, refusing to sign");
const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
if (account.address.toLowerCase() !== String(receipt.job?.evaluator).toLowerCase()) throw new Error("this key is not the job's judge");
const signature = await account.signMessage({ message: { raw: receipt.receiptHash } });
receipt.receiptSignature = { scheme: "EIP-191", signer: account.address, signature, signedAt: new Date().toISOString(), note: "signed after settlement; the hash was already on chain" };
writeFileSync(file, JSON.stringify(receipt, null, 2) + "\n");
console.log(`signed ${file} as ${account.address}`);
