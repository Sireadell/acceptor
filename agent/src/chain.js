// The two job contracts ("rails") Acceptor settles on, and the calls it needs.
// Both emit the same JobSubmitted event and take the same complete/reject
// calls; only getJob returns a different shape.

import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, parseAbi, parseAbiItem } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");

export const VIRTUALS_ACP = "0x0b93793923CD5De81850aF8604a233f3f24d461e";
export const TEST_USDC = "0xECc22a8F6fD62388498fBa19813E214605a2BDb3";
export const STATUS = ["Open", "Funded", "Submitted", "Completed", "Rejected", "Expired"];

export const JOB_SUBMITTED = parseAbiItem(
  "event JobSubmitted(uint256 indexed jobId, address indexed provider, bytes32 deliverable)"
);

// Public Base Sepolia RPC answers eth_getLogs for at most 200 blocks at a time.
const LOG_STEP = BigInt(process.env.LOG_BLOCK_STEP || 190);

export const JOB_FUNDED = parseAbiItem("event JobFunded(uint256 indexed jobId, address indexed client, uint256 amount)");

const SETTLE_ABI = parseAbi([
  "function complete(uint256 jobId, bytes32 reason, bytes optParams)",
  "function reject(uint256 jobId, bytes32 reason, bytes optParams)",
]);

// Virtuals ACP v2 on Base Sepolia (shape read from the live contract).
const ACP_GET_JOB = [
  {
    type: "function",
    name: "getJob",
    stateMutability: "view",
    inputs: [{ name: "jobId", type: "uint256" }],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "client", type: "address" },
          { name: "status", type: "uint8" },
          { name: "provider", type: "address" },
          { name: "expiredAt", type: "uint48" },
          { name: "evaluator", type: "address" },
          { name: "hook", type: "address" },
          { name: "budget", type: "uint256" },
          { name: "description", type: "string" },
        ],
      },
    ],
  },
];

// Our ERC-8183 deployment (contracts/src/interfaces/IERC8183.sol).
const OWN_GET_JOB = [
  {
    type: "function",
    name: "getJob",
    stateMutability: "view",
    inputs: [{ name: "jobId", type: "uint256" }],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "client", type: "address" },
          { name: "status", type: "uint8" },
          { name: "provider", type: "address" },
          { name: "expiredAt", type: "uint48" },
          { name: "evaluator", type: "address" },
          { name: "submittedAt", type: "uint48" },
          { name: "budget", type: "uint256" },
          { name: "hook", type: "address" },
          { name: "paymentToken", type: "address" },
          { name: "providerAgentId", type: "uint256" },
          { name: "description", type: "string" },
          { name: "settledAmount", type: "uint256" },
          { name: "payoutReceiver", type: "address" },
        ],
      },
    ],
  },
];

function ownAddress() {
  if (process.env.OWN_JOB_CONTRACT) return process.env.OWN_JOB_CONTRACT;
  const f = join(REPO, "out", "own-contract-fork.txt");
  if (existsSync(f)) return readFileSync(f, "utf8").trim() || null;
  return null;
}

export function railConfig(rail, overrides = {}) {
  if (rail === "virtuals") {
    return { rail, address: overrides.address || process.env.VIRTUALS_ACP || VIRTUALS_ACP, getJobAbi: ACP_GET_JOB };
  }
  if (rail === "own") {
    const address = overrides.address || ownAddress();
    if (!address) throw new Error("No address for our ERC-8183 contract. Set OWN_JOB_CONTRACT.");
    return { rail, address, getJobAbi: OWN_GET_JOB };
  }
  throw new Error(`Unknown rail "${rail}". Use "virtuals" or "own".`);
}

export function rpcUrl() {
  return process.env.RPC_URL || process.env.FORK_RPC || "http://127.0.0.1:8546";
}

export function clients({ url = rpcUrl(), judgeKey = process.env.JUDGE_KEY } = {}) {
  const transport = http(url);
  const publicClient = createPublicClient({ chain: baseSepolia, transport });
  let walletClient = null;
  if (judgeKey) {
    const account = privateKeyToAccount(judgeKey.startsWith("0x") ? judgeKey : `0x${judgeKey}`);
    walletClient = createWalletClient({ chain: baseSepolia, transport, account });
  }
  return { publicClient, walletClient };
}

export async function readJob(publicClient, cfg, jobId) {
  const j = await publicClient.readContract({
    address: cfg.address,
    abi: cfg.getJobAbi,
    functionName: "getJob",
    args: [BigInt(jobId)],
  });
  return {
    client: j.client,
    provider: j.provider,
    evaluator: j.evaluator,
    status: Number(j.status),
    statusName: STATUS[Number(j.status)] ?? String(j.status),
    expiredAt: Number(j.expiredAt),
    budget: j.budget.toString(),
    description: j.description,
    paymentToken: j.paymentToken ?? TEST_USDC,
    hook: j.hook ?? null,
  };
}

export async function findSubmitted(publicClient, cfg, { fromBlock, toBlock, step = LOG_STEP }) {
  const out = [];
  for (let start = fromBlock; start <= toBlock; start += step) {
    const end = start + step - 1n > toBlock ? toBlock : start + step - 1n;
    const logs = await publicClient.getLogs({ address: cfg.address, event: JOB_SUBMITTED, fromBlock: start, toBlock: end });
    for (const l of logs) {
      out.push({ jobId: l.args.jobId.toString(), provider: l.args.provider, deliverable: l.args.deliverable, block: l.blockNumber });
    }
  }
  return out;
}

// Funded jobs, so the judge can decline one before the seller starts work.
export async function findFunded(publicClient, cfg, { fromBlock, toBlock, step = LOG_STEP }) {
  const out = [];
  for (let start = fromBlock; start <= toBlock; start += step) {
    const end = start + step - 1n > toBlock ? toBlock : start + step - 1n;
    const logs = await publicClient.getLogs({ address: cfg.address, event: JOB_FUNDED, fromBlock: start, toBlock: end });
    for (const l of logs) out.push({ jobId: l.args.jobId.toString(), client: l.args.client, amount: l.args.amount.toString(), block: l.blockNumber });
  }
  return out;
}

export async function sendSettlement(publicClient, walletClient, cfg, { action, jobId, reasonHash }) {
  const hash = await walletClient.writeContract({
    address: cfg.address,
    abi: SETTLE_ABI,
    functionName: action,
    args: [BigInt(jobId), reasonHash, "0x"],
  });
  const r = await publicClient.waitForTransactionReceipt({ hash });
  return { tx: hash, block: r.blockNumber.toString(), status: r.status };
}
