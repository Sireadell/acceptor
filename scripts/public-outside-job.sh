#!/usr/bin/env bash
# One job on public Base Sepolia (TESTNET) where the seller is an outside wallet.
# We are the buyer and the judge. The seller sets the price and submits the work
# from their own wallet. Run the three steps in order:
#
#   scripts/public-outside-job.sh open <seller address>
#     (the seller then calls setBudget(jobId, USDC, 10000000, 0x))
#   scripts/public-outside-job.sh fund <job id>
#     (the seller then sends the report file and calls
#      submit(jobId, keccak256 of the file's exact bytes, 0x))
#   scripts/public-outside-job.sh judge <job id> <report file>
#
# The judge step buys live Telegraph checks (TELEGRAPH_LIVE=0 replays saved ones)
# and moves the test money. Outside check plug-ins are not loaded, so a seller
# that also offers a checker cannot check its own work.
# ORDER, BUDGET, EXPIRES_IN and RPC_PUBLIC can be overridden.
set -euo pipefail
FILE_ARG=""
if [ "${1:-}" = judge ] && [ -n "${3:-}" ]; then FILE_ARG=$(cd "$(dirname "$3")" && pwd)/$(basename "$3"); fi
cd "$(dirname "$0")/.."
LIVE=${TELEGRAPH_LIVE:-1}
set -a; source .env; set +a

if [ -n "${CAST:-}" ]; then C=$CAST; elif command -v cast >/dev/null 2>&1; then C=cast; else C="$HOME/foundry-bin/cast.exe"; fi
R=${RPC_PUBLIC:-https://sepolia.base.org}
USDC=0xECc22a8F6fD62388498fBa19813E214605a2BDb3
BUDGET=${BUDGET:-10000000}   # 10 test USDC
J=$(cat out/own-contract-public.txt); HOOK=$(cat out/flat-fee-hook-public.txt)
export OWN_JOB_CONTRACT=$J FLAT_FEE_HOOK=$HOOK
EXPLORER=https://sepolia.basescan.org/tx
LOG=out/outside-job.log
mkdir -p out
ORDER=${ORDER:-'{"type":"due_diligence","company":"Circle Internet Group, Inc.","requires":["registration","sanctions"],"ask":"Confirm where Circle Internet Group, Inc. is registered and whether it is active, and screen it against sanctions lists."}'}

die() { echo "$*" >&2; exit 1; }
# Prints the transaction hash; stops the run on a failed transaction.
send() {
  local out; out=$($C send --rpc-url $R --private-key "$1" "${@:2}" --json 2>&1) || true
  echo "$out" | grep -q '"status":"0x1"' || die "transaction failed: ${*:2}: $(echo "$out" | tail -c 300)"
  echo "$out" | grep -o '"transactionHash":"0x[0-9a-f]*"' | head -1 | cut -d'"' -f4
}
log() { echo "$*" | tee -a "$LOG"; }

case "${1:-}" in
  open)
    SELLER=${2:-}
    [[ "$SELLER" =~ ^0x[0-9a-fA-F]{40}$ ]] || die "usage: open <seller address>"
    for ours in "$BUYER_ADDR" "$SELLER_ADDR" "$JUDGE_ADDR"; do
      [ "${SELLER,,}" != "${ours,,}" ] || die "That is one of our own wallets, not an outside seller."
    done
    EXP=$(( $($C block --rpc-url $R -f timestamp) + ${EXPIRES_IN:-43200} ))
    START=$($C block-number --rpc-url $R)
    send $BUYER_KEY $USDC "mint(address,uint256)" $BUYER_ADDR $((BUDGET + 1000000)) >/dev/null
    send $BUYER_KEY $USDC "approve(address,uint256)" $J $BUDGET >/dev/null
    send $BUYER_KEY $USDC "approve(address,uint256)" $HOOK 1000000 >/dev/null
    SIG="createJob(address,address,uint48,string,address,uint256)"
    ID=$($C call $J "$SIG(uint256)" $SELLER $JUDGE_ADDR $EXP "$ORDER" $HOOK 0 --from $BUYER_ADDR --rpc-url $R | awk '{print $1}')
    TX=$(send $BUYER_KEY $J "$SIG" $SELLER $JUDGE_ADDR $EXP "$ORDER" $HOOK 0)
    echo "$START" > out/outside-job-$ID.start
    log "== $(date -u +%FT%TZ) TESTNET Base Sepolia, contract $J, outside seller $SELLER"
    log "job $ID opened $EXPLORER/$TX, expires $(date -u -d @$EXP +%FT%TZ 2>/dev/null || echo $EXP)"
    log "Next: the seller calls setBudget($ID, $USDC, $BUDGET, 0x), then run: fund $ID"
    ;;
  fund)
    ID=${2:-}; [ -n "$ID" ] || die "usage: fund <job id>"
    TX=$(send $BUYER_KEY $J "fund(uint256,address,uint256,bytes)" $ID $USDC $BUDGET 0x)
    log "job $ID funded $EXPLORER/$TX"
    log "Next: the seller sends the report file and calls submit($ID, keccak256 of the file, 0x)"
    ;;
  judge)
    ID=${2:-}; [ -n "$ID" ] && [ -f "$FILE_ARG" ] || die "usage: judge <job id> <report file>"
    [ -f out/outside-job-$ID.start ] || die "No record of opening job $ID here."
    START=$(cat out/outside-job-$ID.start)
    # The file must match what the seller submitted on chain, checked before any
    # check is bought. It is copied byte for byte under its hash.
    HASH=$(RPC_URL=$R JOB_ID=$ID START=$START FILE="$(cygpath -m "$FILE_ARG" 2>/dev/null || echo "$FILE_ARG")" node scripts/match-delivery.mjs)
    mkdir -p agent/deliveries
    cp "$FILE_ARG" agent/deliveries/$HASH.json
    log "job $ID: report matches the submitted hash $HASH"
    RPC_URL=$R TELEGRAPH_LIVE=$LIVE ACCEPTOR_SPLITTER=rules node agent/src/watch.js --rail own --once --from-block $START | tee -a "$LOG"
    ;;
  *) die "usage: open <seller address> | fund <job id> | judge <job id> <report file>" ;;
esac
