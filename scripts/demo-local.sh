#!/usr/bin/env bash
# See Acceptor working: on a local copy of Base Sepolia, a buyer opens four
# due-diligence jobs naming Acceptor as judge: right work, wrong work, work with
# a part left out, and work about a near-match company. Acceptor judges all four and
# settles them: COMPLETE pays the seller, REJECT refunds the buyer, HOLD moves
# nothing and the buyer claims a refund once the job expires.
#
# Uses throwaway demo wallets made fresh each run, so no .env and no real keys.
# Telegraph checks are replayed from agent/fixtures (free) unless TELEGRAPH_LIVE=1.
# Needs anvil on 127.0.0.1:8546:  anvil --fork-url https://sepolia.base.org --port 8546
# RAIL=own runs on our ERC-8183 deployment (needs OWN_JOB_CONTRACT or out/own-contract-fork.txt).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "${CAST:-}" ]; then C=$CAST
elif command -v cast >/dev/null 2>&1; then C=cast
elif [ -x "$HOME/foundry-bin/cast.exe" ]; then C="$HOME/foundry-bin/cast.exe"
else echo "cast (Foundry) not found. Set CAST=/path/to/cast."; exit 1; fi
R=${FORK_RPC:-http://127.0.0.1:8546}
RAIL=${RAIL:-virtuals}
USDC=0xECc22a8F6fD62388498fBa19813E214605a2BDb3
BUDGET=10000000   # 10 USDC each
Z=0x0000000000000000000000000000000000000000

$C block-number --rpc-url $R >/dev/null 2>&1 || { echo "No local chain at $R. Start: anvil --fork-url https://sepolia.base.org --port 8546"; exit 1; }
[ -d agent/node_modules ] || (cd agent && npm install --silent)

# Throwaway demo wallets: each key is the hash of a label plus the run time, used only on the
# local copy. Not anvil's default accounts, some of which are hijacked on the
# public test network and break when copied.
RUN=$(date +%s)   # fresh wallets each run, so balances start at zero
wallet() { local k; k=$($C keccak "acceptor-local-demo-$RUN-$1"); echo "$($C wallet address --private-key $k) $k"; }
read BUYER BUYER_K <<<"$(wallet buyer)"
read SELLER SELLER_K <<<"$(wallet seller)"
read JUDGE JUDGE_K <<<"$(wallet judge)"

if [ "$RAIL" = own ]; then
  # Our ERC-8183 contract: reuse the demo deployment if it is still on this
  # local chain, otherwise deploy a fresh one (5% judge fee, 1% platform fee).
  J=${OWN_JOB_CONTRACT:-$(cat out/own-contract-demo.txt 2>/dev/null || true)}
  if [ -z "$J" ] || [ "$($C code $J --rpc-url $R)" = 0x ]; then
    if [ -n "${FORGE:-}" ]; then F=$FORGE; elif command -v forge >/dev/null 2>&1; then F=forge; else F="$HOME/foundry-bin/forge.exe"; fi
    [ -d contracts/lib/openzeppelin-contracts ] || (cd contracts && $F install foundry-rs/forge-std OpenZeppelin/openzeppelin-contracts@v5.6.1 --no-git >/dev/null)
    read ADMIN ADMIN_K <<<"$(RUN=admin wallet admin)"
    $C rpc anvil_setBalance $ADMIN 0x16345785D8A0000 --rpc-url $R >/dev/null
    mkdir -p out
    J=$( (cd contracts && TREASURY=$ADMIN PLATFORM_FEE_BP=100 EVALUATOR_FEE_BP=500 PAYMENT_TOKEN=$USDC \
      $F script script/DeployERC8183.s.sol:DeployERC8183 --rpc-url $R --private-key $ADMIN_K --broadcast 2>&1) | grep "deployed at" | awk '{print $NF}')
    [ -n "$J" ] || { echo "Could not deploy our ERC-8183 contract on the local chain."; exit 1; }
    echo "$J" > out/own-contract-demo.txt
  fi
  export OWN_JOB_CONTRACT=$J
else
  J=0x0b93793923CD5De81850aF8604a233f3f24d461e
fi

send() { local out; out=$($C send --rpc-url $R --private-key "$1" "${@:2}" --json 2>&1) || true; echo "$out" | grep -q '"status":"0x1"' || { echo "transaction failed: ${*:2}: $(echo "$out" | tail -c 300)" >&2; exit 1; }; }
bal() { $C call $USDC "balanceOf(address)(uint256)" $1 --rpc-url $R | awk '{printf "%.2f", $1/1e6}'; }
status() {
  local s
  if [ "$RAIL" = own ]; then
    s=$($C call $J "getJob(uint256)((address,uint8,address,uint48,address,uint48,uint256,address,address,uint256,string,uint256,address))" $1 --rpc-url $R | sed 's/^(//' | cut -d, -f2 | tr -d ' ')
  else
    s=$($C call $J "getJob(uint256)((address,uint8,address,uint48,address,address,uint256,string))" $1 --rpc-url $R | sed 's/^(//' | cut -d, -f2 | tr -d ' ')
  fi
  case $s in 0) echo Open;; 1) echo Funded;; 2) echo "Submitted (money still held)";; 3) echo "Completed (seller paid)";; 4) echo "Rejected (buyer refunded)";; 5) echo "Expired (buyer refunded)";; *) echo "$s";; esac
}
row() { printf "  %-8s buyer %8s   seller %8s   judge %8s   job contract %8s\n" "$1" "$(bal $BUYER)" "$(bal $SELLER)" "$(bal $JUDGE)" "$(bal $J)"; }

CO='Stripe Global Holdings Inc.'
ORDER='{"type":"due_diligence","company":"Stripe Global Holdings Inc.","requires":["registration","sanctions"],"ask":"Confirm that Stripe Global Holdings Inc. is registered in Delaware and active, and screen it against sanctions lists."}'
ORDER_NEAR='{"type":"due_diligence","company":"Stripe, Inc.","requires":["registration","sanctions"],"ask":"Confirm that Stripe, Inc. is registered in Delaware and active, and screen it against sanctions lists."}'
WORK_RIGHT='{"company":"Stripe Global Holdings Inc.","registration":{"jurisdiction":"Delaware","active":true},"sanctions":{"match":false}}'
WORK_WRONG='{"company":"Stripe Global Holdings Inc.","registration":{"jurisdiction":"Delaware","active":true},"sanctions":{"match":true}}'
WORK_PART='{"company":"Stripe Global Holdings Inc.","registration":{"jurisdiction":"Delaware","active":true}}'
WORK_NEAR='{"company":"Stripe, Inc.","registration":{"jurisdiction":"Delaware","active":true},"sanctions":{"match":false}}'

for a in $BUYER $SELLER $JUDGE; do
  $C rpc anvil_setCode $a 0x --rpc-url $R >/dev/null
  $C rpc anvil_setBalance $a 0x16345785D8A0000 --rpc-url $R >/dev/null   # 0.1 test ETH for gas, local copy only
done
START=$($C block-number --rpc-url $R)
EXP=$(( $($C block --rpc-url $R -f timestamp) + 900 ))   # jobs expire in 15 minutes
send $BUYER_K $USDC "mint(address,uint256)" $BUYER $((BUDGET * 4))
send $BUYER_K $USDC "approve(address,uint256)" $J $((BUDGET * 4))

open_job() {   # $1 = order, $2 = work; prints job id
  local id
  if [ "$RAIL" = own ]; then
    local SIG="createJob(address,address,uint48,string,address,uint256)"
    id=$($C call $J "$SIG(uint256)" $SELLER $JUDGE $EXP "$1" $Z 0 --from $BUYER --rpc-url $R)
    send $BUYER_K $J "$SIG" $SELLER $JUDGE $EXP "$1" $Z 0
    send $SELLER_K $J "setBudget(uint256,address,uint256,bytes)" $id $USDC $BUDGET 0x
    send $BUYER_K $J "fund(uint256,address,uint256,bytes)" $id $USDC $BUDGET 0x
  else
    id=$($C call $J "createJob(address,address,uint256,string,address)(uint256)" $SELLER $JUDGE $EXP "$1" $Z --from $BUYER --rpc-url $R)
    send $BUYER_K $J "createJob(address,address,uint256,string,address)" $SELLER $JUDGE $EXP "$1" $Z
    send $SELLER_K $J "setBudget(uint256,uint256,bytes)" $id $BUDGET 0x
    send $BUYER_K $J "fund(uint256,uint256,bytes)" $id $BUDGET 0x
  fi
  local hash; hash=$(node agent/src/deliver.js "$2")
  send $SELLER_K $J "submit(uint256,bytes32,bytes)" $id $hash 0x
  rm -f "agent/receipts/$RAIL-$id.json"
  echo $id
}

refund() {   # $1 = job id
  if $C send --rpc-url $R --private-key $BUYER_K $J "claimRefund(uint256)" $1 --json 2>/dev/null | grep -q '"status":"0x1"'; then
    echo "  job $1: $(status $1)"
  else
    echo "  job $1: claimRefund not available on this contract; status $(status $1)"
  fi
}

echo "Acceptor demo on a local copy of Base Sepolia ($RAIL job contract $J)"
echo "Four due-diligence jobs (registry + sanctions), 10 USDC each, Acceptor named as judge"
echo
row "start"
A=$(open_job "$ORDER" "$WORK_RIGHT");      echo "  job $A: $CO: seller says Delaware, active, no sanctions match   (right)"
B=$(open_job "$ORDER" "$WORK_WRONG");      echo "  job $B: $CO: seller says it matches a sanctions list         (wrong)"
P=$(open_job "$ORDER" "$WORK_PART");       echo "  job $P: $CO: seller left out the sanctions screening         (incomplete)"
N=$(open_job "$ORDER_NEAR" "$WORK_NEAR");  echo "  job $N: Stripe, Inc.: seller says Delaware, active, no match            (near match)"
row "funded"
echo
echo "Acceptor judges and settles:"
JUDGE_KEY=$JUDGE_K RPC_URL=$R node agent/src/watch.js --rail $RAIL --once --from-block $START | sed 's/^/  /'
echo
row "settled"
for id in $A $B $P $N; do echo "  job $id: $(status $id)"; done
echo
echo "Held jobs move no money. Jumping the local clock past expiry and the 1-hour judging grace period, the buyer claims refunds:"
$C rpc evm_increaseTime 4800 --rpc-url $R >/dev/null; $C rpc evm_mine --rpc-url $R >/dev/null
refund $P
refund $N
row "end"
echo
echo "Receipts: agent/receipts/$RAIL-$A.json  $RAIL-$B.json  $RAIL-$P.json  $RAIL-$N.json"
if [ "${TELEGRAPH_LIVE:-0}" != 1 ]; then
  echo "Telegraph checks were replayed from answers bought on 2026-11-27 (agent/fixtures, marked \"recorded\" in each receipt). Nothing was spent on this run."
  node agent/src/ledger.js
fi
