#!/usr/bin/env bash
# The deployer's event benchmarks, one after another (one wallet, so they never collide on nonces).
# Each run records itself in results/ as it finishes; a failed run is logged and the next one starts.
#   caffeinate -i bash bench-all.sh > bench-all.log 2>&1
cd "$(dirname "$0")"
run() { echo "== $(date +%H:%M:%S) $*"; npm run -s "$@" || echo "!! failed: $*"; }

for i in $(seq 1 20); do run trigger -- --mode market --outcome yes --amount 0.5-5; done
for i in $(seq 1 10); do run trigger -- --mode paid --amount 1-4; done
for i in $(seq 1 9); do run trigger -- --mode three --amount 1-4; done
for i in $(seq 1 6); do run trigger -- --mode chain --amount 1-4; done
for i in $(seq 1 9); do run trigger -- --mode uniswap --amount 5-30; done
for i in $(seq 1 8); do
  if [ $((i % 2)) -eq 0 ]; then run trigger -- --mode price --above 2 --amount 1-5; else run trigger -- --mode price --below 2 --amount 1-5; fi
done
run rescue-bench -- --runs 15 --reserve 40
echo "== $(date +%H:%M:%S) all done"
