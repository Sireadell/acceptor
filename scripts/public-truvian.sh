#!/usr/bin/env bash
# Two jobs on public Base Sepolia (TESTNET) judged with Truvian's transfer check as
# outside evidence (Truvian is a separate Season II entry). The work is a claim about
# one Base mainnet transfer, which Truvian's free transfer route can settle:
#   right claim (the transfer went through)   -> COMPLETE, seller paid
#   wrong claim (it says the transfer failed) -> REJECT, buyer refunded
# Wallets are ours, from .env. Writes to out/public-truvian-own.txt.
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
LOG=out/public-truvian-$RAIL.txt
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

ORDER='{"type":"research","ask":"Confirm whether the Base mainnet transfer 0x82e8e8e2d8310b0e222e13e76ef6fb13ff52015848891382d692cd30228f9f57 settled."}'
WORK_RIGHT='{"claims":["The Base mainnet transfer 0x82e8e8e2d8310b0e222e13e76ef6fb13ff52015848891382d692cd30228f9f57 went through."]}'
WORK_WRONG='{"claims":["The Base mainnet transfer 0x82e8e8e2d8310b0e222e13e76ef6fb13ff52015848891382d692cd30228f9f57 failed."]}'

EXP=$(( $($C block --rpc-url $R -f timestamp) + ${EXPIRES_IN:-1200} ))
START=$($C block-number --rpc-url $R)
TOTAL=$((BUDGET * 2))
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
log "== $(date -u +%FT%TZ) TESTNET Base Sepolia, $RAIL contract $J, judge $JUDGE_ADDR (ours), Truvian transfer check =="
row "start"
P1=$(open_job "$ORDER" "$WORK_RIGHT" "right claim"); echo "  job $P1: claim matches the transfer"
P2=$(open_job "$ORDER" "$WORK_WRONG" "wrong claim"); echo "  job $P2: claim says the transfer failed"
row "funded"
echo "Acceptor judges:"
RPC_URL=$R node scripts/watch-outside.mjs --rail $RAIL --once --from-block $START | tee -a "$LOG" | sed 's/^/  /'
row "after judging"
