#!/usr/bin/env bash
# The three keeper batches a network drop cut short on the first night.
cd "$(dirname "$0")"
PN_BASE=https://base-sepolia-rpc.publicnode.com
PN_UNI=https://unichain-sepolia-rpc.publicnode.com
run() { echo "== $(date +%H:%M:%S) $*"; BASE_SEPOLIA_RPC=$PN_BASE UNICHAIN_SEPOLIA_RPC=$PN_UNI npm run --silent keeper -- "$@" --amount 0.5-2 || echo "!! failed: $*"; }
run --direction base-uni --count 40 --poll 1000 --out keeper-testnet-base-uni-1000ms-publicnode.csv
run --direction uni-base --count 30 --poll 250 --out keeper-testnet-uni-base-250ms-publicnode.csv
run --direction base-uni --count 30 --poll 250 --out keeper-testnet-base-uni-250ms-publicnode.csv
echo "== $(date +%H:%M:%S) all done"
