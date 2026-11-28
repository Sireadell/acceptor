#!/usr/bin/env node
// Judge one sample mission order and print the verdict.
//
//   node src/try-mission.js ../examples/missions/15-checkout-on-proof.json
//   node src/try-mission.js <file> --break        (the seller's bad delivery)
//
// Edit the order or the deliverable in the file to try your own case. With no
// keys, claims Telegraph was never asked about are held, never passed. Set
// TELEGRAPH_LIVE=1 and a Telegraph key to buy live answers.
import { readFileSync } from "node:fs";
import { judgeJob } from "./judge.js";

const file = process.argv[2];
if (!file) {
  console.error("usage: node src/try-mission.js <mission.json> [--break]");
  process.exit(2);
}
const sample = JSON.parse(readFileSync(file, "utf8"));
const useBreak = process.argv.includes("--break");
const deliverable = useBreak ? sample.break?.deliverable : sample.deliverable;
if (!deliverable) {
  console.error("this file has no break case");
  process.exit(2);
}

const r = await judgeJob({ jobId: null, rail: "sample", order: sample.order, deliverable });
console.log(`${sample.mission}${useBreak ? " (break case)" : ""}`);
if (useBreak && sample.break.why) console.log(sample.break.why);
console.log(`Verdict: ${r.verdict}`);
console.log(r.reason);
for (const c of r.claims) {
  const src = c.checks.map((k) => `${k.source}${k.priceUsd ? ` $${k.priceUsd}` : ""}`).join(", ") || "no check";
  console.log(`  ${c.status.padEnd(12)} ${c.text}  [${src}]`);
}
console.log(`Checks bought: $${r.spentUsd} live, evidence: ${r.evidence}`);
