#!/usr/bin/env bash
# Deploys our ERC-8183 job contract (5% judge fee, 1% platform fee) on the local
# Base Sepolia copy and runs one job through it. REJECT=1 tests the refund path.
# Needs anvil on 127.0.0.1:8546. Writes the address to out/own-contract-fork.txt.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
C=${CAST:-/c/Users/DELL/foundry-bin/cast.exe}
F=${FORGE:-/c/Users/DELL/foundry-bin/forge.exe}
R=${FORK_RPC:-http://127.0.0.1:8546}
USDC=0xECc22a8F6fD62388498fBa19813E214605a2BDb3
BUDGET=${BUDGET:-10000000}
Z=0x0000000000000000000000000000000000000000
mkdir -p out
for a in $ADMIN_ADDR $BUYER_ADDR $SELLER_ADDR $JUDGE_ADDR; do
  $C rpc anvil_setBalance $a 0x16345785D8A0000 --rpc-url $R >/dev/null
done
bal() { $C call $USDC "balanceOf(address)(uint256)" $1 --rpc-url $R | awk '{print $1}'; }
send() { $C send --rpc-url $R --private-key "$1" "${@:2}" --json | grep -o '"status":"0x[01]"'; }

if [ ! -s out/own-contract-fork.txt ]; then
  (cd contracts && TREASURY=$ADMIN_ADDR PLATFORM_FEE_BP=100 EVALUATOR_FEE_BP=500 PAYMENT_TOKEN=$USDC \
    $F script script/DeployERC8183.s.sol:DeployERC8183 --rpc-url $R --private-key $ADMIN_KEY --broadcast 2>&1) \
    | grep "deployed at" | awk '{print $NF}' > out/own-contract-fork.txt
fi
J=$(cat out/own-contract-fork.txt); echo "contract $J"

send $BUYER_KEY $USDC "mint(address,uint256)" $BUYER_ADDR $BUDGET
send $BUYER_KEY $USDC "approve(address,uint256)" $J $BUDGET
EXP=$(( $($C block --rpc-url $R -f timestamp) + 3600 ))
SIG="createJob(address,address,uint48,string,address,uint256)"
ID=$($C call $J "$SIG(uint256)" $SELLER_ADDR $JUDGE_ADDR $EXP "Acceptor own-contract test" $Z 0 --from $BUYER_ADDR --rpc-url $R)
send $BUYER_KEY $J "$SIG" $SELLER_ADDR $JUDGE_ADDR $EXP "Acceptor own-contract test" $Z 0
echo "job $ID"
send $SELLER_KEY $J "setBudget(uint256,address,uint256,bytes)" $ID $USDC $BUDGET 0x
send $BUYER_KEY $J "fund(uint256,address,uint256,bytes)" $ID $USDC $BUDGET 0x
send $SELLER_KEY $J "submit(uint256,bytes32,bytes)" $ID $($C keccak "deliverable $ID") 0x
echo "before: buyer $(bal $BUYER_ADDR) seller $(bal $SELLER_ADDR) judge $(bal $JUDGE_ADDR) treasury $(bal $ADMIN_ADDR)"
FN=complete; [ "${REJECT:-0}" = 1 ] && FN=reject
send $JUDGE_KEY $J "$FN(uint256,bytes32,bytes)" $ID $($C keccak "receipts $ID") 0x
echo "after:  buyer $(bal $BUYER_ADDR) seller $(bal $SELLER_ADDR) judge $(bal $JUDGE_ADDR) treasury $(bal $ADMIN_ADDR)"
