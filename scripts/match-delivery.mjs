// Prints the hash of a report file if it is exactly what the seller submitted on
// chain for the job; otherwise stops with a reason. Used by public-outside-job.sh.
// Env: JOB_ID, START (block the job was opened), FILE, RPC_URL, OWN_JOB_CONTRACT.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { clients, railConfig, findSubmitted } from "../agent/src/chain.js";

const require = createRequire(new URL("../agent/package.json", import.meta.url));
const { keccak256 } = require("viem");

const { publicClient } = clients();
const cfg = railConfig("own");
const toBlock = await publicClient.getBlockNumber();
const found = (await findSubmitted(publicClient, cfg, { fromBlock: BigInt(process.env.START), toBlock })).find(
  (s) => String(s.jobId) === process.env.JOB_ID
);
if (!found) {
  console.error(`Job ${process.env.JOB_ID} has no submitted work on chain yet.`);
  process.exit(1);
}
const hash = keccak256(readFileSync(process.env.FILE));
if (hash.toLowerCase() !== String(found.deliverable).toLowerCase()) {
  console.error(`The file hashes to ${hash} but the seller submitted ${found.deliverable}. Ask for the exact file.`);
  process.exit(1);
}
console.log(hash);
