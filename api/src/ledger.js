// The public ledger: every job Acceptor has judged on a public network, with the
// receipt, each check, and the transaction that moved the money. Read from the
// proof folder, so what the page shows is what a reader can open and verify.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
const TX = 'https://sepolia.basescan.org/tx/';
const RAILS = { own: 'Acceptor contract', virtuals: 'Virtuals ACP' };

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

// "own job 3 (held): buyer refunded https://..." lines in jobs.log
function refundsFrom(logFile) {
  const out = {};
  if (!existsSync(logFile)) return out;
  for (const line of readFileSync(logFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^(\w+) job (\d+) \(held\): (buyer refunded|verdict fee returned) (https:\/\/\S+)/);
    if (m) (out[`${m[1]}-${m[2]}`] ||= {})[m[3] === 'buyer refunded' ? 'refund' : 'feeReturned'] = m[4];
  }
  return out;
}

export function loadLedger(root = ROOT) {
  const dir = path.join(root, 'proof/base-sepolia/receipts');
  const refunds = ['jobs.log', 'jobs-hold.log'].reduce((all, f) => Object.assign(all, refundsFrom(path.join(root, 'proof/base-sepolia', f))), {});
  const jobs = [];
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      const r = readJson(path.join(dir, f));
      if (!r) continue;
      const key = f.replace('.json', '');
      jobs.push({
        id: key,
        rail: RAILS[r.rail] ?? r.rail,
        network: 'Base Sepolia (TESTNET)',
        contract: r.contract,
        jobId: r.jobId,
        verdict: r.verdict,
        reason: r.reason,
        budgetUsd: Number(r.job?.budget) / 1e6,
        costUsd: r.costUsd,
        evidence: r.evidence,
        claims: (r.claims ?? []).map((c) => ({
          text: c.text,
          status: c.status,
          checks: (c.checks ?? []).map((k) => ({ source: k.source, answer: k.answer ?? null, supports: k.supports, priceUsd: k.priceUsd, secondSource: Boolean(k.secondSource) })),
        })),
        receiptHash: r.receiptHash,
        signedBy: r.receiptSignature?.signer ?? null,
        settlementTx: r.settlement?.tx ? TX + r.settlement.tx : null,
        ...(refunds[key] ? { refundTx: refunds[key].refund ?? null, feeReturnedTx: refunds[key].feeReturned ?? null } : {}),
        receiptFile: `proof/base-sepolia/receipts/${f}`,
        wallets: 'ours',
      });
    }
  }
  const evalSummary = readJson(path.join(root, 'eval/results/summary.json'));
  return {
    title: 'Acceptor job ledger',
    network: 'Base Sepolia (TESTNET). All wallets and test money are ours; no outside jobs are counted here.',
    judge: '0x13DAdC0631DbFa7d96da672BC4d9d813dE97917A',
    contracts: { acceptor: '0x9D4277CEB09DcFE557dDd1c06a593aA740D22b92', flatFeeHook: '0xB37C4439B1578aa034433f130ed3dfbff4944A46', virtualsAcp: '0x0b93793923CD5De81850aF8604a233f3f24d461e' },
    jobs,
    eval: evalSummary,
  };
}
