#!/usr/bin/env bash
# Deploys Clearline to Reactive Lasna + Base Sepolia + Unichain Sepolia.
# Prereqs: .env filled in (see .env.example), deployer funded with lREACT on Lasna and ETH on both L2s.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a

export PRIVATE_KEY
FORGE_FLAGS=(--broadcast ${FORGE_EXTRA_FLAGS:-})

echo "==> 1/4 hub on Lasna"
forge script script/Deploy.s.sol:DeployHub --rpc-url "$LASNA_RPC" "${FORGE_FLAGS[@]}"
HUB=$(jq -r .hub deployments/lasna.json)

echo "==> 2/4 spoke on Base Sepolia"
HUB=$HUB TOKEN=$BASE_USDC CALLBACK_PROXY=$BASE_CALLBACK_PROXY PEER_CHAIN_ID=1301 \
  forge script script/Deploy.s.sol:DeploySpoke --rpc-url "$BASE_SEPOLIA_RPC" "${FORGE_FLAGS[@]}"
BASE_SPOKE=$(jq -r .spoke deployments/84532.json)

echo "==> 3/4 spoke on Unichain Sepolia"
HUB=$HUB TOKEN=$UNI_USDC CALLBACK_PROXY=$UNI_CALLBACK_PROXY PEER_CHAIN_ID=84532 \
  forge script script/Deploy.s.sol:DeploySpoke --rpc-url "$UNICHAIN_SEPOLIA_RPC" "${FORGE_FLAGS[@]}"
UNI_SPOKE=$(jq -r .spoke deployments/1301.json)

echo "==> 4/4 register spokes on the hub"
HUB=$HUB BASE_SPOKE=$BASE_SPOKE UNI_SPOKE=$UNI_SPOKE \
  forge script script/Deploy.s.sol:ConfigureHub --rpc-url "$LASNA_RPC" "${FORGE_FLAGS[@]}"

cat > deployments/testnet.env <<ENV
HUB=$HUB
BASE_SPOKE=$BASE_SPOKE
UNI_SPOKE=$UNI_SPOKE
ENV
echo
echo "Deployed. Hub $HUB | Base spoke $BASE_SPOKE | Unichain spoke $UNI_SPOKE"
echo "Explorer: https://lasna.reactscan.net/address/$HUB"
echo "Next: cd harness && npm run seed -- --amount 20 && npm run latency -- --count 10"
