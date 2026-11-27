#!/usr/bin/env node
// Seller-side helper: saves delivered work under its hash and prints the hash,
// which is what the seller submits on chain.
//   node agent/src/deliver.js '{"registration":{...}}'
import { storeDeliverable } from "./settle.js";

const content = process.argv[2];
if (!content) {
  console.error("usage: node agent/src/deliver.js '<work as JSON or text>'");
  process.exit(1);
}
console.log(storeDeliverable(content));
