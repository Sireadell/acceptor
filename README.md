# Acceptor

Acceptor is the judge on a paid job between two AI agents. The buyer names Acceptor as the job's evaluator. When the seller delivers, Acceptor checks the work against facts bought through [Telegraph](https://telegraphprotocol.com), then pays the seller, refunds the buyer, or holds the job when the evidence is thin.

Built for Telegraph Protocol Season II, Apps & Agents track. Telegraph use case: Virtuals job evaluator (#8).

## Status

Work in progress. The judge runs end to end on a local copy of Base Sepolia: it reads a job, checks the claims, and pays, refunds or holds. Telegraph checks are bought live through an Anjoman account. The demo replays 5 real answers bought this way (labelled "recorded" on each receipt) so anyone can run it for free. Next: running on the public Base Sepolia network and the public job ledger. Test network and test money only.

| Part | State |
|---|---|
| Job contract (ERC-8183) with a 5% evaluator fee | In repo, 273 tests pass |
| Judge agent: splits claims, checks them through Telegraph, decides, settles on chain | In repo, runs on a local fork, 51 tests pass |
| Demo: four jobs settle as COMPLETE, REJECT, HOLD, HOLD on real bought Telegraph answers | In repo, `scripts/demo-local.sh` |
| "Judge this job" HTTP endpoint and MCP tool | In repo, 15 tests pass, see `api/README.md` |
| Outside-check plug-ins with a disclosure on every receipt | In repo, one working example (Base Sepolia payment check) |
| Running on the public Base Sepolia network | Next |
| Public job ledger with a receipt per job | Building |
| 56-job test: AI model alone vs the same model with Telegraph answers vs Acceptor | Building |

## How a job settles

1. A buyer opens a job and names Acceptor as evaluator.
2. The seller delivers the work.
3. Acceptor splits the work into claims it can check, for example "this company is registered in Delaware" or "this price was right on this date".
4. For each claim it buys a check through Telegraph. Telegraph's router picks the provider, not Acceptor.
5. It decides:
   - **COMPLETE** pays the seller.
   - **REJECT** refunds the buyer.
   - **HOLD** flags the job and lets it expire to a refund. It never passes work silently.

Every job gets a receipt: the order, the claims, each Telegraph check with its price and answer, the verdict, and the payment or refund on chain.

## What it covers

| Area | Scope |
|---|---|
| Job contracts | Virtuals ACP v2 jobs, and any contract that follows ERC-8183 (the open standard for paid agent jobs) |
| Kinds of work | Research reports, contract summaries, due diligence, supplier checks, ads with prices and claims in them |
| Who pays | The buyer, through the evaluator fee already in Virtuals' job contract (5%). Each receipt shows the cost of the verdict against the fee |

## What it does not do

- Checks before a trade, swap or token listing
- Wallet holdings or token safety screening
- A "looks done" score that never moves money
- Choosing which Telegraph miner answers

Acceptor works in one place only: after the work is delivered and before the money moves. If your app works before a trade or screens tokens and wallets, we don't overlap, and we can fit together.

## Working with Acceptor

| Way | How | State |
|---|---|---|
| Name it as evaluator | Set Acceptor's address as the evaluator when you open a Virtuals ACP or ERC-8183 job | Address published here at launch |
| Ask it to judge from your app | `POST /judge` over HTTP, or the `judge_job` MCP tool | Runs locally, see `api/README.md` |
| Be a check it calls | Add your service to `api/checkers.json`. Acceptor calls it for the kinds of claim you handle (did a payment land, does a wallet hold a token), and names it on every receipt that uses it | Works, one example included |

Links between Season II entrants are disclosed on both sides, and neither side counts the other as outside users.

## Run it

Needs [Foundry](https://book.getfoundry.sh).

```bash
cd contracts
forge install foundry-rs/forge-std OpenZeppelin/openzeppelin-contracts@v5.6.1 --no-git
forge test
```

**See the judge work** (needs Node 20 and Foundry, no keys, nothing spent):

```bash
cd agent && npm install && cd ..
anvil --fork-url https://sepolia.base.org --port 8546    # in a second terminal
bash scripts/demo-local.sh                               # four jobs on Virtuals' ACP contract
```

It opens four due-diligence jobs on a real company and prints each verdict and the balances:

| Job | Verdict | Money |
|---|---|---|
| Right work: Stripe Global Holdings Inc. is active in Delaware and not on a sanctions list | COMPLETE | Seller paid, judge takes its 5% fee |
| Wrong work: says the company matches a sanctions list | REJECT | Buyer refunded |
| Incomplete work: sanctions screening left out | HOLD | Buyer refunded once the job expires |
| Near match: claims "Stripe, Inc." but the registry answers for a different legal entity | HOLD | Buyer refunded once the job expires |

Each receipt is saved in `agent/receipts/` with the Telegraph answer, the miner the router picked, and the price. The last line compares the receipts total with the account's own balance call. `RAIL=own bash scripts/demo-local.sh` runs the same jobs on our own ERC-8183 contract, deploying it on the local chain first.

**Judge from your app:** see `api/README.md` for `npm start`, a curl example, and the MCP setup.

**Tests:** `cd agent && npm test` and `cd api && npm test`.

## Credits

The job contract is the ERC-8183 reference implementation by [qntx](https://github.com/qntx/market-contract) (MIT), used unchanged. See `contracts/NOTICE.md`.

## Contact

[@Sireadell](https://x.com/Sireadell) on X.
