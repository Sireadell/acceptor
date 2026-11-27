# Acceptor API

Two ways to use Acceptor from your own app, plus a way to plug your own check into it.

| Way | What it is | Where |
|---|---|---|
| Ask it to judge over HTTP | Send a job order and the delivered work, get back COMPLETE, REJECT or HOLD with a receipt | `POST /judge` |
| Ask it to judge over MCP | The same thing as a tool your AI agent can call | `judge_job`, `get_receipt` |
| Be a check it calls | Your service answers one kind of claim, Acceptor calls it for those claims and names you on the receipt | `checkers.json` |

Needs Node 20 or newer.

> Right now this runs on a stand-in judge (`src/stub-judge.js`) while the real one is finished in `agent/`. The stand-in splits the work into sentences and only uses the outside checks below. It buys no Telegraph checks. Every answer says which one ran: `"judgeCore": "stub"` or `"real"`. When `agent/src/judge.js` exists, it is picked up on its own.

## Run it

```bash
cd api
npm install
npm start
```

It listens on port 8787. Set `PORT` to change it.

## Judge a job over HTTP

This job says a payment went through on Base Sepolia, and gives the transaction. Acceptor looks the transaction up on Base's public node and decides.

```bash
curl -s -X POST http://localhost:8787/judge \
  -H "content-type: application/json" \
  -d '{"jobId":"demo-1","rail":"erc8183","order":"Pay the supplier 5 test USDC on Base Sepolia and send me the transaction hash.","deliverable":"Payment sent in transaction 0xedc4fef7b72210380cbfa2f1ca346db8a00f57b41227f5fc008a05f097dc76f4."}'
```

On Windows PowerShell, type `curl.exe` instead of `curl` and put the body in a file: `curl.exe -s -X POST http://localhost:8787/judge -H "content-type: application/json" --data-binary "@job.json"`.

What comes back (shortened):

```json
{
  "receiptId": "rcpt_XgouloykYZty",
  "receiptUrl": "/receipts/rcpt_XgouloykYZty",
  "judgeCore": "stub",
  "verdict": "COMPLETE",
  "reason": "[stub judge] All 1 claims were checked and held up.",
  "claims": [
    {
      "text": "Payment sent in transaction 0xedc4...76f4.",
      "required": true,
      "checks": [
        {
          "source": "base-sepolia-public-rpc",
          "intent": "tx-status",
          "priceUsd": 0,
          "answer": "Transaction succeeded in block 64298472 on Base Sepolia.",
          "supports": true,
          "receipt": { "rpc": "https://sepolia.base.org", "blockNumber": 64298472, "status": "0x1" },
          "outside": true,
          "disclosure": "Outside check, not Telegraph. Read from Base's free public Base Sepolia node. ..."
        }
      ]
    }
  ],
  "costUsd": 0,
  "telegraphCostUsd": 0,
  "outsideChecks": [{ "source": "base-sepolia-public-rpc", "disclosure": "Outside check, not Telegraph. ..." }]
}
```

The three verdicts:

| Verdict | Means |
|---|---|
| COMPLETE | The work held up. Pay the seller. |
| REJECT | A claim the job needs was proven wrong. Refund the buyer. |
| HOLD | Not enough could be checked to pay. The job is flagged, never passed quietly. |

### All endpoints

| Call | Does |
|---|---|
| `POST /judge` | Body: `order` and `deliverable` (text or JSON, each up to 20,000 characters), optional `jobId` and `rail`. Returns the verdict, every check, and a receipt id. |
| `GET /receipts/:id` | The saved receipt for an earlier call. |
| `GET /checkers` | Which checks Acceptor can use, with each outside check's disclosure. |
| `GET /health` | Is it up, and which judge is loaded. |

Bad input gets a short message saying what to fix, for example `"deliverable" is missing`. Requests over 128 KB are refused. Receipts are saved as files in `api/data/receipts/` (set `RECEIPTS_DIR=:memory:` to keep them in memory only).

## Use it from an AI agent (MCP)

The MCP server runs as a local program your agent starts. It has two tools:

| Tool | Does |
|---|---|
| `judge_job` | Same as `POST /judge` |
| `get_receipt` | Same as `GET /receipts/:id` |

For Claude Code:

```bash
claude mcp add acceptor -- node /full/path/to/acceptor/api/src/mcp.js
```

For Claude Desktop, Cursor or any client that reads an `mcpServers` file, paste this and fix the path:

```json
{
  "mcpServers": {
    "acceptor": {
      "command": "node",
      "args": ["/full/path/to/acceptor/api/src/mcp.js"]
    }
  }
}
```

On Windows the path looks like `"C:\\Users\\you\\acceptor\\api\\src\\mcp.js"`.

## Be a check Acceptor calls

Acceptor buys most checks through Telegraph, and Telegraph's router picks who answers. Acceptor never picks a Telegraph provider.

An outside check is different: a service you run that answers one kind of claim. You list it in `checkers.json`, and every receipt that used it shows its name and its disclosure line. Outside checks are kept apart from Telegraph spend on the receipt (`telegraphCostUsd` counts Telegraph only).

The one shipped today looks up whether a Base Sepolia transaction went through, using Base's free public node:

```json
{
  "checkers": [
    {
      "name": "base-sepolia-public-rpc",
      "adapter": "evm-tx-receipt",
      "url": "https://sepolia.base.org",
      "network": "Base Sepolia",
      "handles": ["tx-status"],
      "priceUsd": 0,
      "disclosure": "Outside check, not Telegraph. Read from Base's free public Base Sepolia node. Not run by a Season II entrant and not counted as outside adoption."
    }
  ]
}
```

To add yours, add an entry with:

| Field | What to put |
|---|---|
| `name` | Short name shown on receipts |
| `adapter` | `http-json` for your own service, or `evm-tx-receipt` for any public EVM node |
| `url` | Where Acceptor sends the question |
| `handles` | Which kinds of claim you answer. Today: `tx-status` (a claim that names a transaction hash). The judge can also tag claims with other kinds. |
| `disclosure` | One line shown on every receipt that used you. Say who runs it and any link to Acceptor. |
| `priceUsd` | What one check costs, 0 if free |
| `enabled` | Optional. `false` turns it off without deleting it. |

With `http-json`, Acceptor sends:

```json
{ "claim": { "text": "Payment sent in transaction 0x...", "kinds": ["tx-status"] } }
```

and expects back:

```json
{ "supports": true, "answer": "Seen on chain in block 123", "receipt": { "any": "proof you want kept" } }
```

`supports` is `true` (the claim holds), `false` (it is wrong) or `null` (you could not tell). Answer within 8 seconds.

Season II entrants who become a check are named and disclosed on every receipt, and neither side counts the other as outside users. Run Acceptor against a different list with `ACCEPTOR_CHECKERS=/path/to/checkers.json`.

## Tests

```bash
npm test            # offline, uses a fake chain node
LIVE=1 npm test     # also checks a real Base Sepolia transaction
```
