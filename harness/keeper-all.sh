#!/usr/bin/env bash
# The polling-keeper baseline, in five batches: both directions, a keeper polling every second and one
# polling every 250 ms, and the first direction on two sets of public RPCs (the keeper's speed depends on
# its RPC; Clearline's does not, so the comparison is against whichever keeper does better).
#   caffeinate -dims bash keeper-all.sh > keeper-all.log 2>&1
cd "$(dirname "$0")"
PN_BASE=https://base-sepolia-rpc.publicnode.com
PN_UNI=https://unichain-sepolia-rpc.publicnode.com
run() { echo "== $(date +%H:%M:%S) $*"; npm run --silent keeper -- "$@" --amount 0.5-2 || echo "!! failed: $*"; }
BASE_SEPOLIA_RPC=$PN_BASE UNICHAIN_SEPOLIA_RPC=$PN_UNI run --direction uni-base --count 40 --poll 1000 --out keeper-testnet-uni-base-1000ms-publicnode.csv
BASE_SEPOLIA_RPC=https://sepolia.base.org UNICHAIN_SEPOLIA_RPC=https://sepolia.unichain.org run --direction uni-base --count 40 --poll 1000 --out keeper-testnet-uni-base-1000ms-default.csv
BASE_SEPOLIA_RPC=$PN_BASE UNICHAIN_SEPOLIA_RPC=$PN_UNI run --direction base-uni --count 40 --poll 1000 --out keeper-testnet-base-uni-1000ms-publicnode.csv
BASE_SEPOLIA_RPC=$PN_BASE UNICHAIN_SEPOLIA_RPC=$PN_UNI run --direction uni-base --count 30 --poll 250 --out keeper-testnet-uni-base-250ms-publicnode.csv
BASE_SEPOLIA_RPC=$PN_BASE UNICHAIN_SEPOLIA_RPC=$PN_UNI run --direction base-uni --count 30 --poll 250 --out keeper-testnet-base-uni-250ms-publicnode.csv
echo "== $(date +%H:%M:%S) all done"
