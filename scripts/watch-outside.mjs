// Runs the on-chain watcher with the outside checks from api/checkers.json plugged in.
import { main } from "../agent/src/watch.js";
import { loadRegistry, makeChecker } from "../api/src/checkers.js";

const checkers = loadRegistry().map(makeChecker);
console.log(`outside checks plugged in: ${checkers.map((c) => c.name).join(", ")}`);
main(process.argv.slice(2), { checkers }).catch((err) => {
  console.error(`watcher stopped: ${err.shortMessage || err.message}`);
  process.exit(1);
});
