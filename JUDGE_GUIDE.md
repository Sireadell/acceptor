# Judge guide: check Acceptor in under 5 minutes

No signup and no keys. Everything runs on Base Sepolia, a TESTNET, with test money. All wallets on the ledger are ours.

You need `curl` for steps 1 to 4. Steps 5 to 7 need `git` and Node 20 or newer. I ran every command below on 29 November 2026 against the live service and a fresh clone of this repo.

## 1. Open the ledger (30 seconds)

Open https://acceptor.sireadell.tech in a browser.

At the top is a box where you can judge a sample delivery yourself. Pick what the seller sends (a wrong price, the right prices, or a part left out) and press "Judge this delivery". It replays Telegraph answers saved on 28 November and moves no money.

Further down, the ledger shows 13 jobs judged on the public test network: 10 on our ERC-8183 contract and 3 on Virtuals' ACP contract. 4 were paid (COMPLETE), 6 refunded (REJECT) and 3 held (HOLD). The buttons above the list filter by paid, refunded or held. Open "Claims, checks and receipt" on any job to see its claims, the Telegraph answer behind each one, the price, and the receipt. The link on the right opens the transaction.

The free hosting sleeps when idle. If the page is slow, wait 15 seconds or so and reload.

```bash
curl -s https://acceptor.sireadell.tech/health
```

Expected: `"ok": true` and `"judgeCore": "real"`.

## 2. Ask it to judge a bad delivery (30 seconds)

The buyer asked for Apple's price within 2%. The seller says $448, about 25% too high.

```bash
curl -s -X POST https://acceptor.sireadell.tech/judge \
  -H "content-type: application/json" \
  -d '{"order":{"type":"market_brief","assets":[{"symbol":"AAPL","kind":"stock"},{"symbol":"BTC","name":"Bitcoin","kind":"crypto"}],"tolerancePct":2},"deliverable":{"prices":[{"symbol":"AAPL","priceUsd":448},{"symbol":"BTC","priceUsd":59400}]}}'
```

Expected: `"verdict": "REJECT"`, with the reason `"AAPL is trading at about $448 (within 2%)." (the checks say it is false)`. The Bitcoin claim shows as supported. Each check lists its Telegraph answer and `"priceUsd": 0.01`. `"evidence": "recorded"` means the answers are replayed from checks bought on 28 November.

Now send the right price. Change `448` to `358.5` and run it again. Expected: `"verdict": "COMPLETE"`.

Break it a different way: leave out a part the buyer asked for.

```bash
curl -s -X POST https://acceptor.sireadell.tech/judge \
  -H "content-type: application/json" \
  -d '{"order":{"type":"due_diligence","company":"Stripe Global Holdings Inc.","requires":["registration","sanctions"]},"deliverable":{"registration":{"jurisdiction":"US-DE","active":true}}}'
```

Expected: `"verdict": "REJECT"`, because the sanctions screening was never delivered.

**On Windows PowerShell**, type `curl.exe` instead of `curl`, save the JSON body to a file such as `job.json`, and send it with `--data-binary "@job.json"` in place of `-d '...'`.

## 3. Read the receipt back (10 seconds)

Each answer in step 2 starts with a `receiptId` like `rcpt_heKwCb_WvbQZ`. Put yours in:

```bash
curl -s https://acceptor.sireadell.tech/receipts/rcpt_heKwCb_WvbQZ
```

Expected: the same order, claims, checks and verdict, saved.

## 4. Call it as an AI agent tool, over MCP (30 seconds)

MCP is the standard way AI agents call tools. List the tools:

```bash
curl -s -X POST https://acceptor.sireadell.tech/mcp \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Expected: two tools, `judge_job` and `get_receipt`.

Judge a job through the tool:

```bash
curl -s -X POST https://acceptor.sireadell.tech/mcp \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"judge_job","arguments":{"order":{"type":"market_brief","assets":[{"symbol":"AAPL","kind":"stock"}],"tolerancePct":2},"deliverable":{"prices":[{"symbol":"AAPL","priceUsd":448}]}}}}'
```

Expected: the receipt comes back as text inside the reply, with the verdict REJECT.

## 5. Rerun the 56-job test offline (1 minute)

```bash
git clone https://github.com/Sireadell/acceptor
cd acceptor
npm run eval
```

No install needed for this step. Expected, at the top of the output:

| | A. Model alone | B. Model + Telegraph answers | C. Acceptor |
|---|---|---|---|
| Bad work paid (lower is better) | 12 of 37 | 0 of 37 | 0 of 37 |
| Bad work stopped (refused or held, money safe) | 25 of 37 | 37 of 37 | 37 of 37 |
| Good work paid | 13 of 19 | 17 of 19 | 19 of 19 |
| Good work wrongly refunded | 0 of 19 | 0 of 19 | 0 of 19 |
| Good work held (seller waits) | 6 of 19 | 2 of 19 | 0 of 19 |
| Right call (paid good work or refused bad work) | 32 of 56 | 49 of 56 | 55 of 56 |

Below it come every miss and every job. The same file is saved in `eval/results/RESULTS.md`. Note: 6 of arm B's model calls failed and count as holds. See the README for how to read the table.

## 6. Match a receipt to the money that moved (1 to 2 minutes)

Install the one dependency (it took about a minute and a half on my connection):

```bash
npm --prefix agent install
```

Check public job 2, where the buyer was refunded:

```bash
npm run verify-receipt -- proof/base-sepolia/receipts/own-2.json https://sepolia.basescan.org/tx/0xdd3fd1fb3cb75f155fe88dcc02b372eae48d39c33fb79afe9f01e9d9c1cb5908
```

Expected:

```
MATCH
  . signed by the judge 0x13DAdC0631DbFa7d96da672BC4d9d813dE97917A
  job 2 REJECT, transaction 0xdd3fd1fb3cb75f155fe88dcc02b372eae48d39c33fb79afe9f01e9d9c1cb5908, block 64830821
```

Now try to fool it. Give it job 2's receipt with job 1's payment:

```bash
npm run verify-receipt -- proof/base-sepolia/receipts/own-2.json https://sepolia.basescan.org/tx/0x07ac7cee783bdd4c6fa5835717c6c707eab90a75b180f2e651f2d0aa9f7d9168
```

Expected: `NO MATCH`, with three reasons: wrong job, wrong receipt fingerprint, and the receipt says REJECT but the transaction paid the seller.

Other pairs to try (receipt file, then transaction):

| Job | Receipt | Transaction |
|---|---|---|
| Ours 1, COMPLETE | `proof/base-sepolia/receipts/own-1.json` | `0x07ac7cee783bdd4c6fa5835717c6c707eab90a75b180f2e651f2d0aa9f7d9168` |
| Ours 4, REJECT (missing part) | `proof/base-sepolia/receipts/own-4.json` | `0xe6c227df482110b92c5bcb43dd8f0443b2f78fbb49596e3fe92fdcc3d0d5ddf7` |
| Virtuals 486, REJECT | `proof/base-sepolia/receipts/virtuals-486.json` | `0x7a56882ae5933a46ed71f317575105f657937f562faf199a61eaf3cc1b216dd3` |

## 7. See the fee maths and the mission sample (20 seconds)

```bash
npm run prices
```

Expected: a verdict costs $0.09 at worst, the smallest job judged is $1.80 at Virtuals' 5% fee and $1 on our flat fee, and a $1 job is declined at 5% with "no, fee too small".

```bash
node agent/src/try-mission.js examples/missions/10-market-brief.json --break
```

Expected: `Verdict: REJECT` for the inflated Apple price. Run it without `--break` and you get `Verdict: COMPLETE`. Edit the prices in the file to try your own case.

## What you can't check here

- Outside adoption: there is none yet. Every wallet on the ledger is ours.
- Live Telegraph purchases: the public service replays saved answers. To buy live ones, send your own Telegraph key in the `x-telegraph-key` header.
- The appeal path for a HOLD runs in the tests on a local copy of the network, not on the public one.
