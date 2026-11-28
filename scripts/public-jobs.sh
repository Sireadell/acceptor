#!/usr/bin/env bash
# Three real jobs on public Base Sepolia (TESTNET), judged by Acceptor:
# right work (COMPLETE, seller paid), wrong work (REJECT, buyer refunded) and work
# with a part left out (HOLD, no money moves; the buyer claims a refund after expiry).
#
# Wallets are ours, from .env (BUYER, SELLER, JUDGE). Test USDC is minted by the
# buyer (anyone can mint it on Base Sepolia). Telegraph checks are replayed from
# answers bought on 2026-11-27 unless TELEGRAPH_LIVE=1.
#   RAIL=own       our ERC-8183 contract with the flat verdict fee hook (default)
#   RAIL=virtuals  Virtuals ACP's job contract 0x0b93...461e
# Writes job ids and transaction links to out/public-jobs-<rail>.txt.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a

if [ -n "${CAST:-}" ]; then C=$CAST; elif command -v cast >/dev/null 2>&1; then C=cast; else C="$HOME/foundry-bin/cast.exe"; fi
R=${RPC_PUBLIC:-https://sepolia.base.org}
RAIL=${RAIL:-own}
USDC=0xECc22a8F6fD62388498fBa19813E214605a2BDb3
BUDGET=${BUDGET:-10000000}   # 10 test USDC each
Z=0x0000000000000000000000000000000000000000
EXPLORER=https://sepolia.basescan.org/tx
LOG=out/public-jobs-$RAIL.txt
mkdir -p out

if [ "$RAIL" = own ]; then
  J=$(cat out/own-contract-public.txt); HOOK=$(cat out/flat-fee-hook-public.txt)
  export OWN_JOB_CONTRACT=$J FLAT_FEE_HOOK=$HOOK
else
  J=0x0b93793923CD5De81850aF8604a233f3f24d461e; HOOK=$Z
fi

# Prints the transaction hash; stops the run on a failed transaction.
send() {
  local out; out=$($C send --rpc-url $R --private-key "$1" "${@:2}" --json 2>&1) || true
  echo "$out" | grep -q '"status":"0x1"' || { echo "transaction failed: ${*:2}: $(echo "$out" | tail -c 300)" >&2; exit 1; }
  echo "$out" | grep -o '"transactionHash":"0x[0-9a-f]*"' | head -1 | cut -d'"' -f4
}
bal() { $C call $USDC "balanceOf(address)(uint256)" $1 --rpc-url $R | awk '{printf "%.2f", $1/1e6}'; }
row() { printf "  %-8s buyer %8s   seller %8s   judge %8s\n" "$1" "$(bal $BUYER_ADDR)" "$(bal $SELLER_ADDR)" "$(bal $JUDGE_ADDR)"; }
log() { echo "$*" | tee -a "$LOG"; }

ORDER='{"type":"due_diligence","company":"Stripe Global Holdings Inc.","requires":["registration","sanctions"],"ask":"Confirm that Stripe Global Holdings Inc. is registered in Delaware and active, and screen it against sanctions lists."}'
WORK_RIGHT='{"company":"Stripe Global Holdings Inc.","registration":{"jurisdiction":"Delaware","active":true},"sanctions":{"match":false}}'
WORK_WRONG='{"company":"Stripe Global Holdings Inc.","registration":{"jurisdiction":"Delaware","active":true},"sanctions":{"match":true}}'
WORK_PART='{"company":"Stripe Global Holdings Inc.","registration":{"jurisdiction":"Delaware","active":true}}'

EXP=$(( $($C block --rpc-url $R -f timestamp) + ${EXPIRES_IN:-1200} ))
START=$($C block-number --rpc-url $R)
TOTAL=$((BUDGET * 3))
send $BUYER_KEY $USDC "mint(address,uint256)" $BUYER_ADDR $((TOTAL + 1000000)) >/dev/null
send $BUYER_KEY $USDC "approve(address,uint256)" $J $TOTAL >/dev/null
[ "$RAIL" = own ] && send $BUYER_KEY $USDC "approve(address,uint256)" $HOOK 1000000 >/dev/null

open_job() {   # $1 order, $2 work, $3 label; prints the job id
  local id tx
  if [ "$RAIL" = own ]; then
    local SIG="createJob(address,address,uint48,string,address,uint256)"
    id=$($C call $J "$SIG(uint256)" $SELLER_ADDR $JUDGE_ADDR $EXP "$1" $HOOK 0 --from $BUYER_ADDR --rpc-url $R)
    tx=$(send $BUYER_KEY $J "$SIG" $SELLER_ADDR $JUDGE_ADDR $EXP "$1" $HOOK 0)
    send $SELLER_KEY $J "setBudget(uint256,address,uint256,bytes)" $id $USDC $BUDGET 0x >/dev/null
    send $BUYER_KEY $J "fund(uint256,address,uint256,bytes)" $id $USDC $BUDGET 0x >/dev/null
  else
    id=$($C call $J "createJob(address,address,uint256,string,address)(uint256)" $SELLER_ADDR $JUDGE_ADDR $EXP "$1" $Z --from $BUYER_ADDR --rpc-url $R)
    tx=$(send $BUYER_KEY $J "createJob(address,address,uint256,string,address)" $SELLER_ADDR $JUDGE_ADDR $EXP "$1" $Z)
    send $SELLER_KEY $J "setBudget(uint256,uint256,bytes)" $id $BUDGET 0x >/dev/null
    send $BUYER_KEY $J "fund(uint256,uint256,bytes)" $id $BUDGET 0x >/dev/null
  fi
  local hash; hash=$(node agent/src/deliver.js "$2")
  local stx; stx=$(send $SELLER_KEY $J "submit(uint256,bytes32,bytes)" $id $hash 0x)
  echo "$RAIL job $id ($3): opened $EXPLORER/$tx, submitted $EXPLORER/$stx" >> "$LOG"
  echo $id
}

log ""
log "== $(date -u +%FT%TZ) TESTNET Base Sepolia, $RAIL contract $J, judge $JUDGE_ADDR (ours) =="
row "start"
A=$(open_job "$ORDER" "$WORK_RIGHT" "right work");   echo "  job $A: right work"
B=$(open_job "$ORDER" "$WORK_WRONG" "wrong work");   echo "  job $B: wrong work (claims a sanctions match)"
P=$(open_job "$ORDER" "$WORK_PART" "incomplete");    echo "  job $P: sanctions screening left out"
row "funded"
echo "Acceptor judges and settles:"
RPC_URL=$R node agent/src/watch.js --rail $RAIL --once --from-block $START | tee -a "$LOG" | sed 's/^/  /'
row "settled"
log "Held job $P expires at $(date -u -d @$EXP +%FT%TZ 2>/dev/null || echo $EXP); refund opens 1 hour later: RAIL=$RAIL scripts/public-refund.sh $P"
