#!/usr/bin/env bash
# Deploys Clearline to Reactive Lasna + Base Sepolia + Unichain Sepolia.
# Prereqs: .env filled in (see .env.example), deployer funded with lREACT on Lasna and ETH on both L2s.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
# Public RPCs drop connections now and then; point at another without editing .env.
BASE_SEPOLIA_RPC=${BASE_RPC_OVERRIDE:-$BASE_SEPOLIA_RPC}
UNICHAIN_SEPOLIA_RPC=${UNI_RPC_OVERRIDE:-$UNICHAIN_SEPOLIA_RPC}

export PRIVATE_KEY
FORGE_FLAGS=(--broadcast ${FORGE_EXTRA_FLAGS:-})
# Lasna's RPC rejects a transaction whose gas limit x max fee exceeds 1 REACT. Its base fee sits at
# 100 gwei, and forge's default headroom (twice the base fee, 1.3x the gas estimate) puts the hub
# deployment over that cap. It also rejects a zero priority fee.
LASNA_FLAGS=(--broadcast ${LASNA_FORGE_FLAGS:---with-gas-price 110gwei --priority-gas-price 1 --gas-estimate-multiplier 115})

# A step that fails (public RPCs do) can be repeated on its own: FROM=3 ./script/deploy.sh
FROM=${FROM:-1}

if [ "$FROM" -le 1 ]; then
  echo "==> 1/6 hub on Lasna"
  forge script script/Deploy.s.sol:DeployHub --rpc-url "$LASNA_RPC" "${LASNA_FLAGS[@]}"
fi
HUB=$(jq -r .hub deployments/lasna.json)

if [ "$FROM" -le 2 ]; then
  echo "==> 2/6 spoke on Base Sepolia"
  HUB=$HUB TOKEN=$BASE_USDC CALLBACK_PROXY=$BASE_CALLBACK_PROXY PEER_CHAIN_ID=1301 \
    forge script script/Deploy.s.sol:DeploySpoke --rpc-url "$BASE_SEPOLIA_RPC" "${FORGE_FLAGS[@]}"
fi
BASE_SPOKE=$(jq -r .spoke deployments/84532.json)

if [ "$FROM" -le 3 ]; then
  echo "==> 3/6 spoke on Unichain Sepolia"
  HUB=$HUB TOKEN=$UNI_USDC CALLBACK_PROXY=$UNI_CALLBACK_PROXY PEER_CHAIN_ID=84532 \
    forge script script/Deploy.s.sol:DeploySpoke --rpc-url "$UNICHAIN_SEPOLIA_RPC" "${FORGE_FLAGS[@]}"
fi
UNI_SPOKE=$(jq -r .spoke deployments/1301.json)

if [ "$FROM" -le 4 ]; then
  echo "==> 4/6 ERC-7683 resolver on Base Sepolia"
  HUB=$HUB SPOKE=$BASE_SPOKE PEER_CHAIN_ID=1301 PEER_TOKEN=$UNI_USDC \
    forge script script/Deploy.s.sol:DeployResolver --rpc-url "$BASE_SEPOLIA_RPC" "${FORGE_FLAGS[@]}"
fi

if [ "$FROM" -le 5 ]; then
  echo "==> 5/6 ERC-7683 resolver on Unichain Sepolia"
  HUB=$HUB SPOKE=$UNI_SPOKE PEER_CHAIN_ID=84532 PEER_TOKEN=$BASE_USDC \
    forge script script/Deploy.s.sol:DeployResolver --rpc-url "$UNICHAIN_SEPOLIA_RPC" "${FORGE_FLAGS[@]}"
fi

if [ "$FROM" -le 6 ]; then
  echo "==> 6/6 register spokes on the hub"
  HUB=$HUB BASE_SPOKE=$BASE_SPOKE UNI_SPOKE=$UNI_SPOKE \
    forge script script/Deploy.s.sol:ConfigureHub --rpc-url "$LASNA_RPC" "${LASNA_FLAGS[@]}"
fi

cat > deployments/testnet.env <<ENV
HUB=$HUB
BASE_SPOKE=$BASE_SPOKE
UNI_SPOKE=$UNI_SPOKE
ENV
echo
echo "Deployed. Hub $HUB | Base spoke $BASE_SPOKE | Unichain spoke $UNI_SPOKE"
echo "Explorer: https://lasna.reactscan.net/address/$HUB"
echo "Next: cd harness && npm run seed -- --amount 20 && npm run latency -- --count 10"
