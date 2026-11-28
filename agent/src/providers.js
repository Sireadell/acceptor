// Who to ask for a second source: the best-scoring miner on an intent in the
// latest scored round, leaving out our own miners and anyone already asked.
// Scores come from Telegraph's public explorer (read only, free).

export const EXPLORER_URL = (process.env.TELEGRAPH_EXPLORER_URL || "https://anjoman.ai/api/explorer").replace(/\/$/, "");

// Our own Telegraph miners. Never used as evidence for our own verdicts.
export const OWN_MINERS = new Set(["txlens", "telegraph-sentinel", "asklens"]);

const cache = new Map();
const CACHE_MS = 10 * 60 * 1000;

async function getJson(url, fetchFn) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

async function epochRows(epoch, fetchFn) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const d = await getJson(`${EXPLORER_URL}/scores?epoch=${epoch}&limit=500&offset=${offset}`, fetchFn);
    rows.push(...(d.scores || []));
    if (rows.length >= (d.total ?? 0) || !(d.scores || []).length) break;
  }
  return rows;
}

// Ranked miners for one intent, from the newest round that scored it (looking
// back a few rounds, since a fresh round may score only a handful of intents).
export async function rankedProviders(intent, { fetchFn = fetch, lookBack = 6 } = {}) {
  const hit = cache.get(intent);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  const board = await getJson(`${EXPLORER_URL}/leaderboard/miners`, fetchFn);
  let list = [];
  for (let e = Number(board.epoch); e >= 0 && e > Number(board.epoch) - lookBack; e--) {
    const rows = (await epochRows(e, fetchFn)).filter((r) => r.intent_id === intent && !r.failure_reason && Number(r.score) > 0);
    if (rows.length) {
      list = rows.sort((a, b) => a.rank - b.rank).map((r) => ({ slug: r.miner_slug, rank: r.rank, score: Number(r.score), epoch: e }));
      break;
    }
  }
  cache.set(intent, { at: Date.now(), list });
  return list;
}

// The best miner not yet asked and not ours. `exclude` holds slugs or display
// names of miners already asked, compared loosely ("Some Miner" = "some-miner").
export async function nextBestProvider(intent, { exclude = [], fetchFn = fetch } = {}) {
  const loose = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const skip = new Set(exclude.filter(Boolean).map(loose));
  const list = await rankedProviders(intent, { fetchFn });
  return list.find((p) => !OWN_MINERS.has(p.slug) && !skip.has(loose(p.slug))) || null;
}

export function clearProviderCache() {
  cache.clear();
}
