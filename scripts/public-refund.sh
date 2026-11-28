#!/usr/bin/env bash
# After a held job expires (plus the contract's 1-hour judging grace period),
# the buyer claims the budget back. On our contract the buyer also takes back
# the flat verdict fee from the hook, since no verdict was given.
#   RAIL=own scripts/public-refund.sh 3
#   RAIL=virtuals scripts/public-refund.sh 487
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
if [ -n "${CAST:-}" ]; then C=$CAST; elif command -v cast >/dev/null 2>&1; then C=cast; else C="$HOME/foundry-bin/cast.exe"; fi
R=${RPC_PUBLIC:-https://sepolia.base.org}
RAIL=${RAIL:-own}
ID=${1:?job id}
LOG=out/public-jobs-$RAIL.txt
if [ "$RAIL" = own ]; then J=$(cat out/own-contract-public.txt); else J=0x0b93793923CD5De81850aF8604a233f3f24d461e; fi

tx() { $C send --rpc-url $R --private-key "$BUYER_KEY" "$@" --json | grep -o '"transactionHash":"0x[0-9a-f]*"' | head -1 | cut -d'"' -f4; }
T=$(tx $J "claimRefund(uint256)" $ID)
echo "$RAIL job $ID (held): buyer refunded https://sepolia.basescan.org/tx/$T" | tee -a "$LOG"
if [ "$RAIL" = own ]; then
  T2=$(tx $(cat out/flat-fee-hook-public.txt) "reclaim(uint256)" $ID)
  echo "$RAIL job $ID (held): verdict fee returned https://sepolia.basescan.org/tx/$T2" | tee -a "$LOG"
fi
