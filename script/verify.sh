#!/usr/bin/env bash
# Verifies the deployed contracts on Sourcify (no API key needed). Run after ./script/deploy.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a

HUB=$(jq -r .hub deployments/lasna.json)
BASE_SPOKE=$(jq -r .spoke deployments/84532.json)
UNI_SPOKE=$(jq -r .spoke deployments/1301.json)
BASE_RESOLVER=$(jq -r .resolver deployments/resolver-84532.json)
UNI_RESOLVER=$(jq -r .resolver deployments/resolver-1301.json)

verify() { echo "==> $2 at $1"; forge verify-contract "$1" "$2" "${@:3}" --verifier sourcify; }

verify "$HUB" src/ClearlineHub.sol:ClearlineHub --chain 5318007 --rpc-url "$LASNA_RPC"
verify "$BASE_SPOKE" src/ClearlineSpoke.sol:ClearlineSpoke --chain base-sepolia
verify "$UNI_SPOKE" src/ClearlineSpoke.sol:ClearlineSpoke --chain unichain-sepolia
verify "$BASE_RESOLVER" src/erc7683/ClearlineResolver.sol:ClearlineResolver --chain base-sepolia
verify "$UNI_RESOLVER" src/erc7683/ClearlineResolver.sol:ClearlineResolver --chain unichain-sepolia
