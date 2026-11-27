// The one place that turns a "judge this job" request into a verdict and a
// saved receipt. Both the HTTP server and the MCP server call this.
import { judgeJob, telegraphChecker, coreKind } from './core.js';
import { loadRegistry, makeChecker, describe } from './checkers.js';
import { createStore } from './store.js';

export const LIMITS = { fieldChars: 20000, jobIdChars: 128, railChars: 64 };

export class InputError extends Error {}

function checkField(name, value, required) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new InputError(`"${name}" is missing. Send the ${name === 'order' ? 'job order (what the buyer asked for)' : 'delivered work'} as text or JSON.`);
    return;
  }
  if (typeof value !== 'string' && typeof value !== 'object') {
    throw new InputError(`"${name}" must be text or a JSON object.`);
  }
  const size = typeof value === 'string' ? value.length : JSON.stringify(value).length;
  if (size > LIMITS.fieldChars) throw new InputError(`"${name}" is too long (${size} characters, limit ${LIMITS.fieldChars}).`);
}

export function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InputError('Send a JSON object with "order" and "deliverable".');
  }
  checkField('order', input.order, true);
  checkField('deliverable', input.deliverable, true);
  if (input.jobId !== undefined) {
    if (!['string', 'number'].includes(typeof input.jobId) || String(input.jobId).length > LIMITS.jobIdChars) {
      throw new InputError(`"jobId" must be text or a number, up to ${LIMITS.jobIdChars} characters.`);
    }
  }
  if (input.rail !== undefined) {
    if (typeof input.rail !== 'string' || input.rail.length > LIMITS.railChars) {
      throw new InputError(`"rail" must be text, up to ${LIMITS.railChars} characters (for example "virtuals-acp" or "erc8183").`);
    }
  }
  return {
    jobId: input.jobId === undefined ? null : String(input.jobId),
    rail: input.rail ?? null,
    order: input.order,
    deliverable: input.deliverable,
  };
}

export function createService({ registry, store, extraCheckers = [] } = {}) {
  const entries = registry ?? loadRegistry();
  const receipts = store ?? createStore();
  const outside = entries.map(makeChecker);
  const byName = new Map(entries.map((e) => [e.name, e]));

  let telegraph = null;
  try { telegraph = telegraphChecker({}); } catch { telegraph = null; }

  function checkers() {
    return [...(telegraph ? [telegraph] : []), ...outside, ...extraCheckers];
  }

  async function judge(input) {
    const job = validate(input);
    const result = await judgeJob(job, { checkers: checkers() });

    // Make sure every check from an outside source carries its disclosure,
    // even if the judge core dropped extra fields.
    const used = new Map();
    let telegraphCostUsd = 0;
    let outsideCostUsd = 0;
    for (const claim of result.claims ?? []) {
      for (const check of claim.checks ?? []) {
        const entry = byName.get(check.source);
        if (entry || check.outside) {
          check.outside = true;
          check.disclosure = check.disclosure ?? entry?.disclosure ?? 'Outside check, not Telegraph.';
          used.set(check.source, check.disclosure);
          outsideCostUsd += Number(check.priceUsd) || 0;
        } else {
          telegraphCostUsd += Number(check.priceUsd) || 0;
        }
      }
    }

    const receipt = {
      id: receipts.newId(),
      createdAt: new Date().toISOString(),
      judgeCore: coreKind,
      job,
      verdict: result.verdict,
      reason: result.reason,
      claims: result.claims ?? [],
      costUsd: result.costUsd ?? telegraphCostUsd + outsideCostUsd,
      telegraphCostUsd,
      outsideChecks: [...used].map(([source, disclosure]) => ({ source, disclosure })),
    };
    receipts.save(receipt);
    return receipt;
  }

  return {
    judge,
    getReceipt: (id) => receipts.get(id),
    isReceiptId: (id) => receipts.isId(id),
    listCheckers: () => ({
      telegraph: telegraph ? { name: telegraph.name, note: 'Telegraph router picks the provider. Acceptor never chooses it.' } : null,
      outside: entries.map(describe),
    }),
    coreKind,
  };
}
