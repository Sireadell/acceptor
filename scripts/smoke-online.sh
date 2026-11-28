#!/usr/bin/env bash
# What a fresh machine runs to see the public judge work. Prints each call and
# how long it took, so a cold start shows up as a slow first call.
#   scripts/smoke-online.sh https://your-service.onrender.com
set -euo pipefail
BASE=${1:?base url, for example https://acceptor-judge.onrender.com}
BASE=${BASE%/}
t() { local s; s=$(date +%s.%N); "$@"; local e; e=$(date +%s.%N); printf "   (%.1fs)\n" "$(echo "$e - $s" | bc 2>/dev/null || awk "BEGIN{print $e-$s}")"; }
echo "1. health (the first call after idle includes the cold start)"
t curl -fsS "$BASE/health"; echo
echo "2. ledger"
t curl -fsS "$BASE/ledger.json" -o /dev/null -w "   %{http_code}, %{size_download} bytes\n"
echo "3. judge a job over HTTP"
t curl -fsS -X POST "$BASE/judge" -H "content-type: application/json" -d '{"order":{"type":"price_report","assets":[{"symbol":"BTC","kind":"crypto","name":"Bitcoin"}]},"deliverable":{"prices":[{"symbol":"BTC","priceUsd":1}]}}' | head -c 700; echo
echo "4. judge a job through the agent tool (MCP)"
t curl -fsS -X POST "$BASE/mcp" -H "content-type: application/json" -H "accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | head -c 300; echo
