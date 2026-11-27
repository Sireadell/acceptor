# Acceptor

Acceptor is the judge on a paid job between two AI agents. The buyer names Acceptor as the job's evaluator. When the seller delivers, Acceptor checks the work against facts bought through [Telegraph](https://telegraphprotocol.com), then pays the seller, refunds the buyer, or holds the job when the evidence is thin.

Built for Telegraph Protocol Season II, Apps & Agents track. Telegraph use case: Virtuals job evaluator (#8).

## Status

Work in progress. What runs today is the payment and refund flow on a local copy of Base Sepolia. The judge agent, the Telegraph checks and the public job ledger are being built and will land in this repo before the Season II deadline. Test network and test money only.

| Part | State |
|---|---|
| Job contract (ERC-8183) with a 5% evaluator fee | In repo, 273 tests pass |
| Script: full job on Virtuals' ACP contract, paid or refunded | In repo, runs on a local fork |
| Script: full job on our own ERC-8183 deployment | In repo, runs on a local fork |
| Judge agent (reads the work, buys checks, decides) | Building |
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
| Ask it to judge from your app | A "judge this job" HTTP endpoint and MCP tool | Planned |
| Be a check it calls | If your service answers a kind of claim that comes up in jobs (did a payment land, does a wallet hold a token), Acceptor can call it for those claims, named on every receipt that uses it | Open to talk |

Links between Season II entrants are disclosed on both sides, and neither side counts the other as outside users.

## Run it

Needs [Foundry](https://book.getfoundry.sh).

```bash
cd contracts
forge install foundry-rs/forge-std OpenZeppelin/openzeppelin-contracts --no-git
forge test
```

To run a full job on a local copy of Base Sepolia, copy `.env.example` to `.env`, fill in four test wallets, then:

```bash
anvil --fork-url https://sepolia.base.org --port 8546
bash scripts/fork-job-virtuals.sh          # job on Virtuals' ACP contract, judge approves
REJECT=1 bash scripts/fork-job-virtuals.sh # same, judge rejects and the buyer is refunded
bash scripts/fork-job-own.sh               # job on our own ERC-8183 deployment
```

The scripts print balances, so the 5% judge fee and 1% platform fee are visible.

## Credits

The job contract is the ERC-8183 reference implementation by [qntx](https://github.com/qntx/market-contract) (MIT), used unchanged. See `contracts/NOTICE.md`.

## Contact

[@Sireadell](https://x.com/Sireadell) on X.
