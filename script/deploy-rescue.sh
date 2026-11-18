#!/usr/bin/env bash
# Deploys Rescue on top of a Clearline deployment (run ./script/deploy.sh first):
#   1. RescueGuard on Lasna, funded with lREACT (a Clearline condition contract)
#   2. on Base Sepolia: Morpho's Chainlink oracle (from Morpho's own factory), a WETH/USDC market
#      on Morpho Blue at an 86% LLTV, and RescueReceiver
#   3. point the guard at that market, Chainlink's ETH/USD aggregator and the receiver
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
BASE_SEPOLIA_RPC=${BASE_RPC_OVERRIDE:-$BASE_SEPOLIA_RPC}
export PRIVATE_KEY
LASNA_FLAGS=(--broadcast ${LASNA_FORGE_FLAGS:---with-gas-price 110gwei --priority-gas-price 1 --gas-estimate-multiplier 115})
FROM=${FROM:-1}
HUB=$(jq -r .hub deployments/lasna.json)
BASE_SPOKE=$(jq -r .spoke deployments/84532.json)

if [ "$FROM" -le 1 ]; then
  echo "==> 1/3 RescueGuard on Lasna"
  HUB=$HUB forge script script/DeployRescue.s.sol:DeployRescueGuard --rpc-url "$LASNA_RPC" "${LASNA_FLAGS[@]}"
fi
GUARD=$(jq -r .guard deployments/rescue-lasna.json)

if [ "$FROM" -le 2 ]; then
  echo "==> 2/3 oracle, Morpho market and RescueReceiver on Base Sepolia"
  BASE_SPOKE=$BASE_SPOKE forge script script/DeployRescue.s.sol:DeployRescueBase --rpc-url "$BASE_SEPOLIA_RPC" --broadcast
fi
RECEIVER=$(jq -r .receiver deployments/rescue-84532.json)
MARKET_ID=$(jq -r .marketId deployments/rescue-84532.json)

if [ "$FROM" -le 3 ]; then
  echo "==> 3/3 configure the guard"
  GUARD=$GUARD MARKET_ID=$MARKET_ID RECEIVER=$RECEIVER \
    forge script script/DeployRescue.s.sol:ConfigureRescueGuard --rpc-url "$LASNA_RPC" "${LASNA_FLAGS[@]}"
fi
echo "Rescue deployed. Guard $GUARD | Receiver $RECEIVER | Morpho market $MARKET_ID"
