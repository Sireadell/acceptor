#!/usr/bin/env bash
# Runs one full job on a local copy of Virtuals' job contract (Base Sepolia fork):
# buyer opens a job naming our judge, seller sets a price, buyer pays into the job,
# seller submits, judge approves (or rejects with REJECT=1). Prints balances so the
# 5% judge fee and 1% platform fee are visible. Needs anvil running on 127.0.0.1:8546.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
C=${CAST:-/c/Users/DELL/foundry-bin/cast.exe}
R=${FORK_RPC:-http://127.0.0.1:8546}
ACP=0x0b93793923CD5De81850aF8604a233f3f24d461e
USDC=0xECc22a8F6fD62388498fBa19813E214605a2BDb3
BUDGET=${BUDGET:-10000000}   # 10 USDC (6 decimals)

for a in $BUYER_ADDR $SELLER_ADDR $JUDGE_ADDR; do
  $C rpc anvil_setBalance $a 0x16345785D8A0000 --rpc-url $R >/dev/null   # 0.1 ETH, local copy only
done
bal() { $C call $USDC "balanceOf(address)(uint256)" $1 --rpc-url $R | awk '{print $1}'; }
send() { $C send --rpc-url $R --private-key "$1" "${@:2}" --json | grep -o '"status":"0x[01]"'; }

send $BUYER_KEY $USDC "mint(address,uint256)" $BUYER_ADDR $BUDGET
send $BUYER_KEY $USDC "approve(address,uint256)" $ACP $BUDGET
EXP=$(( $($C block --rpc-url $R -f timestamp) + 3600 ))
ID=$($C call $ACP "createJob(address,address,uint256,string,address)(uint256)" $SELLER_ADDR $JUDGE_ADDR $EXP "Acceptor fork test" 0x0000000000000000000000000000000000000000 --from $BUYER_ADDR --rpc-url $R)
send $BUYER_KEY $ACP "createJob(address,address,uint256,string,address)" $SELLER_ADDR $JUDGE_ADDR $EXP "Acceptor fork test" 0x0000000000000000000000000000000000000000
echo "job $ID"
send $SELLER_KEY $ACP "setBudget(uint256,uint256,bytes)" $ID $BUDGET 0x
send $BUYER_KEY $ACP "fund(uint256,uint256,bytes)" $ID $BUDGET 0x
DELIV=$($C keccak "deliverable for job $ID")
send $SELLER_KEY $ACP "submit(uint256,bytes32,bytes)" $ID $DELIV 0x
echo "before: buyer $(bal $BUYER_ADDR) seller $(bal $SELLER_ADDR) judge $(bal $JUDGE_ADDR)"
REASON=$($C keccak "receipt bundle for job $ID")
if [ "${REJECT:-0}" = 1 ]; then
  send $JUDGE_KEY $ACP "reject(uint256,bytes32,bytes)" $ID $REASON 0x
else
  send $JUDGE_KEY $ACP "complete(uint256,bytes32,bytes)" $ID $REASON 0x
fi
echo "after:  buyer $(bal $BUYER_ADDR) seller $(bal $SELLER_ADDR) judge $(bal $JUDGE_ADDR)"
$C call $ACP "getJob(uint256)((address,uint8,address,uint48,address,address,uint256,string))" $ID --rpc-url $R
