#!/usr/bin/env bash
# Chainlink ETH/USD runs, unattended: each opens an escrow that pays when the price moves $1.50 past
# where it was, alternating below and above. A price that does not cross within the wait is cancelled
# and refunded by the run itself, so a quiet market costs a failed run, not an order left listening.
#   caffeinate -dims bash bench-price.sh 20 > bench-price.log 2>&1
# Stops after 5 failures in a row: past that, something other than a quiet price is wrong.
cd "$(dirname "$0")"
runs="${1:-20}"
fails=0
for i in $(seq 1 "$runs"); do
  if [ $((i % 2)) -eq 0 ]; then side=--above; else side=--below; fi
  echo "== $(date +%H:%M:%S) run $i of $runs: trigger -- --mode price $side 1.5 --amount 20-100"
  if npm run --silent trigger -- --mode price "$side" 1.5 --amount 20-100; then fails=0; else
    echo "!! failed: run $i"
    sleep 60   # a dropped network fails several runs in a row: give it a minute
    fails=$((fails + 1))
    if [ "$fails" -ge 5 ]; then echo "5 failures in a row: stopping"; exit 1; fi
  fi
done
echo "== $(date +%H:%M:%S) all done"
