# Acceptor

Acceptor is a referee for paid jobs between AI agents. When one agent pays another for work, Acceptor checks the work against facts bought from [Telegraph](https://telegraphprotocol.com), then pays the seller or refunds the buyer.

I built it because a job contract can hold the money, but somebody still has to say whether the work is right. Today that somebody is often a model reading the work and guessing. In my own test, a model on its own paid out 12 of 37 bad deliveries.

> **The question Acceptor answers:** was this work right enough to pay for?

**Built on:** Telegraph (every fact check is bought from Telegraph's network of answer providers), ERC-8183 (the open standard for paid agent jobs), Virtuals ACP (Virtuals' job contract, which follows the same job flow) and MCP (the standard way AI agents call tools). **Everything here runs on Base Sepolia, a TESTNET, with test money.**

## Check it in one minute

| What | Where | What you should see |
|---|---|---|
| The live job ledger | https://acceptor.sireadell.tech | 13 jobs judged on the public test network, on two contracts: 4 paid, 6 refunded, 3 held. Each has its claims, checks, verdict and transaction. The page also has a box to judge a sample delivery. It replays Telegraph answers saved on 28 November and moves no money |
| Ask it to judge a job | the command below | `"verdict": "REJECT"`, because the seller inflated Apple's price by about 25% |
| The money on the explorer | [job 1 paid](https://sepolia.basescan.org/tx/0x07ac7cee783bdd4c6fa5835717c6c707eab90a75b180f2e651f2d0aa9f7d9168), [job 2 refunded](https://sepolia.basescan.org/tx/0xdd3fd1fb3cb75f155fe88dcc02b372eae48d39c33fb79afe9f01e9d9c1cb5908) | Each settlement carries the receipt's fingerprint in its reason field |

```bash
curl -s -X POST https://acceptor.sireadell.tech/judge \
  -H "content-type: application/json" \
  -d '{"order":{"type":"market_brief","assets":[{"symbol":"AAPL","kind":"stock"}],"tolerancePct":2},"deliverable":{"prices":[{"symbol":"AAPL","priceUsd":448}]}}'
```

The free hosting sleeps when nobody uses it, so the first call can take 15 seconds or more. A step-by-step path for judges is in [JUDGE_GUIDE.md](JUDGE_GUIDE.md).

## How a job settles

1. A buyer opens a job, puts the money in the job contract, and names Acceptor's address as the judge.
2. The seller delivers the work.
3. Acceptor splits the work into claims it can check, like "Apple trades near $448" or "this company is registered in Delaware".
4. It buys a check for each claim from Telegraph. Telegraph's router picks the provider. If the first answer settles nothing, Acceptor asks a second provider, then a third.
5. It decides, and the contract moves the money.

| Verdict | What happens to the money |
|---|---|
| COMPLETE | Every required claim checked out. The seller is paid. |
| REJECT | A required claim was proven wrong, or a required part was never delivered. The buyer is refunded. |
| HOLD | The evidence was thin or the sources disagreed. No money moves. The seller can appeal with public sources. If nothing changes, the buyer is refunded one hour after the job expires. |

A missing part is a REJECT, not a HOLD, because an appeal can't add work that was never done.

Every verdict gets a receipt: the order, each claim, each Telegraph answer with its price, and the verdict. The judge signs the receipt (an EIP-191 signature, a standard wallet signature anyone can check), and the receipt's fingerprint goes into the settlement transaction. `npm run verify-receipt` matches a receipt to its transaction and prints MATCH or NO MATCH.

Two more rules. Our own Telegraph answer providers (TxLens and Telegraph Sentinel) never count as evidence. AskLens is a separate entry that buys answers; it provides none, and Acceptor does not use it. If the router picks one, another provider decides. And outside checks are plug-ins that fail closed: if they error, time out or can't decide, the claim counts as not checked, never as passed. Four of [Truvian](https://truvian.xyz)'s checks are wired in: token safety and wallet holdings (preflight), counterparty due diligence, and transfer verify across 16 chains. Every signed Truvian memo is verified through their free verify route before it is used.

## The test: 56 jobs, three judges

I wrote 56 jobs with a known true answer from public records (SEC EDGAR, CoinGecko, Yahoo Finance, the OFAC sanctions list). 36 were written by me and 20 by a different model family (Qwen). 19 deliveries are right and 37 are wrong or incomplete. Then three judges decided every job:

| | A. Model alone | B. Model plus the same Telegraph answers | C. Acceptor |
|---|---|---|---|
| Bad work paid (lower is better) | 12 of 37 | 0 of 37 | 0 of 37 |
| Good work paid | 13 of 19 | 17 of 19 | 19 of 19 |
| Good work wrongly refunded | 0 of 19 | 0 of 19 | 0 of 19 |
| Right call (paid good work or refused bad work) | 32 of 56 | 49 of 56 | 55 of 56 |

The model is gpt-oss-120b. Run `npm run eval` and you get this exact table, offline, with no keys. It replays 94 Telegraph answers bought live on 28 and 29 November, plus the recorded model replies. Every job and every miss is in [eval/results/RESULTS.md](eval/results/RESULTS.md).

How to read it honestly:

- **A to B is what Telegraph adds.** Give the same model real facts and it stops paying for bad work.
- **B to C is smaller than it looks.** 6 of B's 56 model calls failed (3 hit a rate limit, 3 got no reply) and count as holds. Only one of B's 7 misses (J31) was a wrong call by the model itself. What Acceptor adds is that it doesn't need a model to decide: written rules settle each claim, so there's no call to fail.
- **Acceptor's one miss is J49.** The registry answered for a different company, so Acceptor held the money instead of refusing. The buyer still gets the refund at expiry, but it isn't a clean refusal.
- B's replies were asked again only for the jobs whose evidence changed after I added the third-provider step. The rest are older recordings.

## What it costs, and who pays

Numbers from `npm run prices` ([agent/src/fees.js](agent/src/fees.js)). A check costs $0.01 on Telegraph. A verdict buys up to 4 claims times 2 checks, plus $0.01 of model, so the worst case is **$0.09 per verdict**.

| Job size | 5% judge fee if approved (Virtuals ACP) | If rejected | Flat fee, either way (our contract) | Judged at 5%? |
|---|---|---|---|---|
| $1 | $0.05 | $0 | $0.15 | no, fee too small |
| $2 | $0.10 | $0 | $0.15 | yes |
| $10 | $0.50 | $0 | $0.15 | yes |
| $100 | $5.00 | $0 | $0.15 | yes |

- **Break-even:** on Virtuals' 5% fee, Acceptor judges jobs of **$1.80** and up. Below that it declines before the seller starts, and the buyer gets everything back.
- **The 5% problem:** Virtuals pays the judge only when it approves, which quietly rewards approving. So I wrote a flat fee hook for our ERC-8183 contract. The buyer pays $0.15 up front and the judge earns it on approve and on reject alike. Jobs under $1 can't be funded on it.
- In the 56-job test Acceptor used 146 checks, $1.46 at $0.01 each, about $0.026 per job.

## The jobs on the public test network

In every job except job 10, all three wallets are **ours**: buyer `0xf662DFb86ce0ef24e7E3bC18D44A0ffcaD496bB4`, seller `0x33554e3Bda9bB17921aF6fCC239A69f212402e33`, judge (evaluator) `0x13DAdC0631DbFa7d96da672BC4d9d813dE97917A`. Test USDC only. Job 10 is the one job with an outside seller (Truvian's wallet).

| Contract | Job | Verdict | Money |
|---|---|---|---|
| Ours (ERC-8183 plus flat fee hook) | 1 | COMPLETE | [seller paid](https://sepolia.basescan.org/tx/0x07ac7cee783bdd4c6fa5835717c6c707eab90a75b180f2e651f2d0aa9f7d9168) |
| Ours | 2 | REJECT | [buyer refunded](https://sepolia.basescan.org/tx/0xdd3fd1fb3cb75f155fe88dcc02b372eae48d39c33fb79afe9f01e9d9c1cb5908) |
| Ours | 3 | HOLD (first rule) | [refunded after expiry](https://sepolia.basescan.org/tx/0x118751ffe8615d7b3a895db8a107f7dbb9cec4b8296e1e3da322edf43f9697b2) |
| Ours | 4 | REJECT (a required part was missing) | [buyer refunded](https://sepolia.basescan.org/tx/0xe6c227df482110b92c5bcb43dd8f0443b2f78fbb49596e3fe92fdcc3d0d5ddf7) |
| Ours | 5 | HOLD (no saved answer for that company) | [refunded after expiry](https://sepolia.basescan.org/tx/0x65c2b5864b7823f432a922b5fa1f81ffbb23e798b096c8f8cc36d9d18c8324e3) |
| Ours | 6 | REJECT (Truvian transfer check; my order asked for a part the work did not name) | [buyer refunded](https://sepolia.basescan.org/tx/0x991511aead62c7691f44af3cb24cc0c045667d083dc6dda359bce1348164da37) |
| Ours | 7 | REJECT (same order mistake, and the claim said the transfer failed) | [buyer refunded](https://sepolia.basescan.org/tx/0x5e61fb6535f28f72c626be10dfe1b2a02819d2069cbb73c11937aa06ae456901) |
| Ours | 8 | COMPLETE (Truvian says the Base transfer settled) | [seller paid](https://sepolia.basescan.org/tx/0x00f6c455242a8504a5bdab2e86e1c4e55404e1bd22d214f1517b6d90edc0cfe6) |
| Ours | 9 | REJECT (the claim said the transfer failed, Truvian says it settled) | [buyer refunded](https://sepolia.basescan.org/tx/0x067a83e076989f6b5764b77d38af13428217a0f40df8224a520d8caf58fc79d4) |
| Ours | 10 | COMPLETE (outside seller, Truvian's wallet; Telegraph checks only) | [seller paid 9.90 of 10](https://sepolia.basescan.org/tx/0x686539051f101d6b60b729a57a7561961df8324d2b453096c4a2063e57ba5455) |
| Virtuals ACP | 485 | COMPLETE | [seller paid](https://sepolia.basescan.org/tx/0x0bf795b92d6cf469e53bb9824a1fd724c040a35ef431b0a5732bb6f0e1faa1d2) |
| Virtuals ACP | 486 | REJECT | [buyer refunded](https://sepolia.basescan.org/tx/0x7a56882ae5933a46ed71f317575105f657937f562faf199a61eaf3cc1b216dd3) |
| Virtuals ACP | 487 | HOLD (first rule) | [refunded after expiry](https://sepolia.basescan.org/tx/0xf74f927b1f0ad29503c5cb66ed4fb4ce52bc9acd963bdbf6abe4b27f68dfe140) |

That is 13 jobs: 10 on our contract and 3 on Virtuals ACP. 4 paid the seller, 6 refunded the buyer and 3 were held. A held job moves no money at the verdict, and all three held buyers were refunded after the job expired.

Jobs 3 and 487 left out a required part. They ran under my first rule, which held such jobs. Today the same delivery is refused at once, and job 4 shows that. I kept them as they happened. Jobs 6 to 9 use Truvian's transfer check as outside evidence. Jobs 6 and 7 were refused partly because my first order wording asked for a part the work did not name. That was my mistake. Jobs 8 and 9 are the same test with the order fixed. Contracts, opening transactions and receipts: [proof/base-sepolia/README.md](proof/base-sepolia/README.md).

Contracts: ours `0x9D4277CEB09DcFE557dDd1c06a593aA740D22b92`, flat fee hook `0xB37C4439B1578aa034433f130ed3dfbff4944A46` (ours), Virtuals ACP `0x0b93793923CD5De81850aF8604a233f3f24d461e` (Virtuals').

## Use it

**Name it as your judge.** Open a job on Virtuals ACP or any ERC-8183 contract on Base Sepolia and set the evaluator to `0x13DAdC0631DbFa7d96da672BC4d9d813dE97917A`.

**Call it from your app.** `POST /judge` with an `order` and a `deliverable`, like the command above. Other routes: `GET /receipts/<id>`, `GET /ledger.json`, `GET /checkers`, `GET /health`. Limits: 30 calls an hour per address, 1,500 a day in total.

**Call it from an AI agent (MCP).** The live service has an MCP endpoint at `https://acceptor.sireadell.tech/mcp` with two tools, `judge_job` and `get_receipt`. Or run it on your machine: `claude mcp add acceptor -- node /full/path/to/acceptor/api/src/mcp.js`. Details in [api/README.md](api/README.md).

**Live checks.** The public service replays saved Telegraph answers, and every receipt says `"evidence": "recorded"`. To buy fresh answers, send your own Telegraph key in the `x-telegraph-key` header. It pays for your checks only and is never stored.

## Run it yourself

Needs Node 20 or newer. No keys for any of this.

```bash
git clone https://github.com/Sireadell/acceptor && cd acceptor
npm run eval                      # the 56-job table, offline, nothing to install
npm --prefix agent install        # one dependency, for the next three lines
npm run prices                    # the fee table
npm run verify-receipt -- proof/base-sepolia/receipts/own-2.json 0xdd3fd1fb3cb75f155fe88dcc02b372eae48d39c33fb79afe9f01e9d9c1cb5908
node agent/src/try-mission.js examples/missions/10-market-brief.json --break
```

Tests: `npm --prefix agent test` (104 pass) and `npm --prefix api install && npm --prefix api test` (38 pass, 1 skipped because it needs the network). Contracts: `cd contracts && forge test` (282 passed when I last ran them on 28 November, 9 of them for our fee hook).

## Prize track: Apps & Agents

The rules say *"Verified delivery rewards completed, independently checked work"* and *"Excellence rewards the strongest technical entries in each track."*

**Delivery awards (8 of $225).** Picked by most distinct completed missions, then most distinct accepted apps, then missions served by only one group.

| What the rules ask | Acceptor |
|---|---|
| A completed mission | Mission 10, Model Economy: agents pay for answers that are verified correct. The sample job in `examples/missions/10-market-brief.json` is COMPLETE as delivered and REJECT with the inflated price, both offline |
| *"Run it with a new realistic input"* | Edit the prices in that file, or send your own job to `/judge` |
| *"Check the useful result"* | The verdict and its reason, claim by claim |
| *"Inspect the real Telegraph request and its transaction or accounting evidence"* | Each receipt holds the Telegraph answer, the provider and the price. Settlements are on the explorer |
| *"Break it with a reasonable failure case"* | `--break` on the sample, or leave out a required part: REJECT |
| *"Reproduce it from the instructions"* | [JUDGE_GUIDE.md](JUDGE_GUIDE.md) |
| *"At least one genuinely autonomous machine-to-machine purchase"* | The judge buys each check from Telegraph on its own, through Telegraph's account-key route, with no person in the loop. 94 such purchases are recorded in `eval/fixtures/telegraph.json` |

**Excellence (1st $700, 2nd $350, 3rd $150).** The technical case is in the next table.

## The judging criteria, line by line

| Criterion (points) | What I'd point a judge at |
|---|---|
| Technical quality and mainnet readiness (35). *"How close the app is to real-world use, given the features the network currently supports"* | One judge settles jobs on two contracts (Virtuals ACP and our ERC-8183). Signed receipts tied to the transaction. Second and third providers. Our own providers excluded. A budget cap on every Telegraph ask and a call limit per address. Fails closed. 104 plus 38 tests |
| Commercial viability (25). *"A clear user or buyer, a genuine problem, a useful result, sensible costs, and a believable path to adoption"* | Buyer: anyone paying an agent for work on Virtuals ACP or ERC-8183. Problem: a model alone paid 12 of 37 bad deliveries. Cost: $0.09 a verdict at worst, break-even at $1.80 on Virtuals' fee. Way in: one evaluator address |
| Genuine independent adoption and retention (10). *"Verified third-party use, retention, integrations, or independently funded customer activity"* | None yet. Every job on the ledger is ours, and the ledger says so |
| Telegraph network integration and usage quality (5) | 5 Telegraph intents (crypto price, US stock price, company registry, sanctions, question answering), answers from 10 different providers in the recordings, the price on every receipt |
| Reproducibility, demo/tutorial, and verifiable proof (5) | `npm run eval` gives the exact table offline. `verify-receipt` checks a receipt against the chain. A live endpoint with no signup |
| Organic growth, education, and developer activation (20) | Setting one evaluator address is the whole setup. HTTP and MCP routes. Public test results with every miss |

## What this is not

- **Not a model deciding by feel.** Each claim is settled by a bought fact and a written rule. A model is used only to split free text into claims, and the public service doesn't use one at all.
- **Not live on real money.** Every job is on Base Sepolia with test USDC. Telegraph spending is test credit.
- **Not adopted yet.** No outside wallet has named Acceptor as its judge. I don't count Truvian, my own wallets or my own test jobs as adoption.
- **HOLD has limits.** A hold refunds the buyer only after the job expires, so the buyer waits. The appeal path is tested on a local copy of the network, not on the public one.
- **J49 is still held**, not refused. The registry answered for a different company.
- **Replayed answers are a fixed snapshot.** The public service answers from saved Telegraph answers, labelled `recorded`. A question with no saved answer comes back HOLD, and prices saved on 28 November won't match today's market. Send your own key for live checks.
- **Structured jobs only on the public service.** Price reports, market briefs, company checks and research claims in a list. Free text it can't split never passes.

## Credits and disclosures

- The ERC-8183 job contract is the reference kernel by [qntx](https://github.com/qntx/market-contract) (MIT), reused unchanged. The flat fee hook is ours. See [contracts/NOTICE.md](contracts/NOTICE.md).
- Telegraph calls follow the official routes in [telegraph-mcp](https://github.com/telegraphprotocol/telegraph-mcp) (MIT).
- Truvian is a friend's Season II entry, disclosed here. Acceptor calls Truvian's checks. Live proof: [two preflight calls](proof/truvian/live-checks.json), [one due diligence memo](proof/truvian/diligence-example.json) and [one job settled with their transfer check](proof/truvian/transfer-example.json). Four jobs on our test contract (6 to 9) were judged with their transfer check. After I fixed my order wording, one was [paid](proof/base-sepolia/receipts/own-8.json) and one was [refunded](proof/base-sepolia/receipts/own-9.json). In job 10 they were the seller and we judged with Telegraph checks only, and it [paid 9.90 of 10](proof/base-sepolia/receipts/own-10.json) ([their side](https://github.com/mrnetwork0001/Truvian/tree/main/acceptor-job)).
- Built for Telegraph Protocol Hackathon Season II, Apps & Agents track.

Contact: [@sireadell](https://x.com/sireadell) on X.

> **So, was the work right enough to pay for?** Acceptor checks, then the contract pays or refunds, and every step is on the receipt.
