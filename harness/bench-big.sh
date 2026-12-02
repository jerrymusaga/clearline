#!/usr/bin/env bash
# Event benchmarks with larger escrows: markets at 100 to 300 USDC, Uniswap at 100 to 250. The Uniswap
# pool was deepened about tenfold for these, so each dip sells ten times the default step.
#   bash bench-big.sh            # 10 markets, then 8 Uniswap runs
#   bash bench-big.sh uniswap    # start at the Uniswap runs
# Every payout comes from Base's pool: before each run, when it holds under 1,500 USDC, the deployer
# deposits its own Base USDC (less 50) back in as LP, so a payout never queues on a short pool.
# Stops after 3 failures in a row: something is wrong that more runs will not fix.
cd "$(dirname "$0")"
set -a; . ../.env; set +a
RPC=https://base-sepolia-rpc.publicnode.com
SPOKE=0xAb713FfAEC50735438457ef7877eA38b2241a9A0
USDC=0x036CbD53842c5426634e7929541eC2318f3dCF7e
ME=0xaA7B6944272a98F29Bd00337A0602080522212B6
from="${1:-market}"
fails=0
keep_pool() {
  local pool have amt
  pool=$(cast call $SPOKE 'liquidity()(uint256)' --rpc-url $RPC | cut -d' ' -f1)
  [ "$pool" -ge 1500000000 ] && return
  have=$(cast call $USDC 'balanceOf(address)(uint256)' $ME --rpc-url $RPC | cut -d' ' -f1)
  amt=$((have - 50000000))
  [ "$amt" -le 0 ] && { echo "!! Base pool at $pool and nothing to deposit"; return; }
  cast send $USDC 'approve(address,uint256)' $SPOKE $amt --private-key "$PRIVATE_KEY" --rpc-url $RPC >/dev/null
  cast send $SPOKE 'depositLiquidity(uint256)' $amt --private-key "$PRIVATE_KEY" --rpc-url $RPC >/dev/null \
    && echo "deposited $amt into Base's pool (it held $pool)"
}
run() {
  keep_pool
  echo "== $(date +%H:%M:%S) $*"
  if npm run --silent "$@"; then fails=0; else
    echo "!! failed: $*"
    fails=$((fails + 1))
    if [ "$fails" -ge 3 ]; then echo "3 failures in a row: stopping"; exit 1; fi
  fi
}
if [ "$from" = market ]; then for i in $(seq 1 ${MARKETS:-10}); do run trigger -- --mode market --outcome yes --amount 100-300; done; fi
for i in $(seq 1 8); do run trigger -- --mode uniswap --amount 100-250 --sell 0.04; done
echo "== $(date +%H:%M:%S) all done"
