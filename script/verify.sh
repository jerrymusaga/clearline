#!/usr/bin/env bash
# Verifies the deployed contracts on Sourcify (no API key needed). Run after ./script/deploy.sh.
# A contract created by a deploy script can come back as extra_file_input_bug (the IR pipeline
# compiles it together with the script); script/verify-full-input.py resubmits it with the
# script's whole compiler input.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a

HUB=$(jq -r .hub deployments/lasna.json)
MODULE=$(jq -r .module deployments/lasna.json)
BASE_SPOKE=$(jq -r .spoke deployments/84532.json)
UNI_SPOKE=$(jq -r .spoke deployments/1301.json)
BASE_RESOLVER=$(jq -r .resolver deployments/resolver-84532.json)
UNI_RESOLVER=$(jq -r .resolver deployments/resolver-1301.json)

verify() { echo "==> $2 at $1"; forge verify-contract "$1" "$2" "${@:3}" --verifier sourcify; }

verify "$HUB" src/ClearlineHub.sol:ClearlineHub --chain 5318007 --rpc-url "$LASNA_RPC"
verify "$MODULE" src/ClearlineHubModule.sol:ClearlineHubModule --chain 5318007 --rpc-url "$LASNA_RPC"
verify "$BASE_SPOKE" src/ClearlineSpoke.sol:ClearlineSpoke --chain base-sepolia
verify "$UNI_SPOKE" src/ClearlineSpoke.sol:ClearlineSpoke --chain unichain-sepolia
verify "$BASE_RESOLVER" src/erc7683/ClearlineResolver.sol:ClearlineResolver --chain base-sepolia
verify "$UNI_RESOLVER" src/erc7683/ClearlineResolver.sol:ClearlineResolver --chain unichain-sepolia

# Rescue, when deployed (./script/deploy-rescue.sh)
if [ -f deployments/rescue-lasna.json ] && [ -f deployments/rescue-84532.json ]; then
  GUARD=$(jq -r .guard deployments/rescue-lasna.json)
  RECEIVER=$(jq -r .receiver deployments/rescue-84532.json)
  verify "$GUARD" src/rescue/RescueGuard.sol:RescueGuard --chain 5318007 --rpc-url "$LASNA_RPC"
  verify "$RECEIVER" src/rescue/RescueReceiver.sol:RescueReceiver --chain base-sepolia
fi

# EventTrigger, ScheduledPayout and the demo market, when deployed (script/DeployConditions.s.sol)
if [ -f deployments/conditions-lasna.json ]; then
  verify "$(jq -r .eventTrigger deployments/conditions-lasna.json)" src/conditions/EventTrigger.sol:EventTrigger --chain 5318007 --rpc-url "$LASNA_RPC"
  verify "$(jq -r .scheduledPayout deployments/conditions-lasna.json)" src/examples/ScheduledPayout.sol:ScheduledPayout --chain 5318007 --rpc-url "$LASNA_RPC"
fi
if [ -f deployments/demo-84532.json ]; then
  verify "$(jq -r .market deployments/demo-84532.json)" src/examples/DemoMarket.sol:DemoMarket --chain base-sepolia
fi
