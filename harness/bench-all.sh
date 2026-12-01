#!/usr/bin/env bash
# The deployer's event benchmarks, one after another (one wallet, so they never collide on nonces).
# Each run records itself in results/ as it finishes; a failed run is logged and the next one starts.
# Three failures in a row stop everything: the wallet or a pool is probably short, and more runs would fail too.
#   caffeinate -i bash bench-all.sh > bench-all.log 2>&1
#   bash bench-all.sh uniswap   # start at a section: market, paid, three, chain, uniswap, price, rescue
cd "$(dirname "$0")"
from="${1:-market}"
started=0
fails=0
section() { [ "$1" = "$from" ] && started=1; [ $started -eq 1 ]; }
run() {
  echo "== $(date +%H:%M:%S) $*"
  if npm run -s "$@"; then fails=0; else
    echo "!! failed: $*"
    fails=$((fails + 1))
    if [ $fails -ge 3 ]; then echo "!! three failures in a row: stopping"; exit 1; fi
  fi
}

if section market; then for i in $(seq 1 20); do run trigger -- --mode market --outcome yes --amount 0.5-5; done; fi
if section paid; then for i in $(seq 1 10); do run trigger -- --mode paid --amount 1-4; done; fi
if section three; then for i in $(seq 1 9); do run trigger -- --mode three --amount 1-4; done; fi
if section chain; then for i in $(seq 1 6); do run trigger -- --mode chain --amount 1-4; done; fi
if section uniswap; then for i in $(seq 1 9); do run trigger -- --mode uniswap --amount 5-30; done; fi
if section price; then
  for i in $(seq 1 8); do
    if [ $((i % 2)) -eq 0 ]; then run trigger -- --mode price --above 2 --amount 1-5; else run trigger -- --mode price --below 2 --amount 1-5; fi
  done
fi
if section rescue; then run rescue-bench -- --runs 15 --reserve 40; fi
echo "== $(date +%H:%M:%S) all done"
