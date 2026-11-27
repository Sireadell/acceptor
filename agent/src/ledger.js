#!/usr/bin/env node
// Prints one line comparing what the bought answers' receipts add up to with
// what the Anjoman account showed as unbilled when they were recorded. The
// numbers come from agent/fixtures; a gap is shown as a number, not explained.
import { readFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DEFAULT_FIXTURES } from "./telegraph-checker.js";

export function ledgerLine(path = DEFAULT_FIXTURES) {
  if (!existsSync(path)) return null;
  const rows = JSON.parse(readFileSync(path, "utf8")).ledger || [];
  const base = rows.find((r) => r.event === "baseline");
  const asks = rows.filter((r) => r.event !== "baseline");
  if (!asks.length) return null;
  const receipts = asks.reduce((s, r) => s + (Number(r.receiptUsd) || 0), 0);
  const last = asks[asks.length - 1];
  const unbilled = last.unbilledUsd === null || last.unbilledUsd === undefined ? null : last.unbilledUsd - (base?.unbilledUsd ?? 0);
  const fmt = (n) => `$${n.toFixed(2)}`;
  const gap = unbilled !== null && Math.abs(unbilled - receipts) > 1e-9 ? `, a gap of ${fmt(unbilled - receipts)} the receipts do not explain` : "";
  return `Bought answers: ${asks.length} asks, receipts total ${fmt(receipts)}; the Anjoman account showed ${
    unbilled === null ? "no unbilled figure" : `${fmt(unbilled)} unbilled`
  } after the last one (from its balance call${gap}).`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const line = ledgerLine();
  if (line) console.log(line);
}
