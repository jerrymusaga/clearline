#!/usr/bin/env bash
# Installs pinned Solidity dependencies into lib/.
set -euo pipefail
cd "$(dirname "$0")/.."
FLAGS=()
# Plain clones when this is not a git checkout, and in CI (no commits from the runner).
if [ ! -d .git ] || [ -n "${CI:-}" ]; then FLAGS=(--no-git); fi
forge install "${FLAGS[@]}" foundry-rs/forge-std@v1.17.0
forge install "${FLAGS[@]}" OpenZeppelin/openzeppelin-contracts@v5.4.0
forge install "${FLAGS[@]}" Reactive-Network/reactive-lib-omni@3ade0dcf1d27e67e5783ef807e73a1b9e0c0cce8
echo "dependencies installed; run: forge build && forge test"
