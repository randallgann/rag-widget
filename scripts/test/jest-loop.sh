#!/usr/bin/env bash
# TEST_FLAKES R5: run the full jest N times, keep each run's json, stop at the first red, print a tally.
# Usage: scripts/test/jest-loop.sh <N> <outdir> [jest args…]   (from the rag-widget root; one heavy verify: ask for the slot)
# touch <outdir>/PAUSE holds the loop between runs (to lend the slot); rm it to continue.
set -u
n="${1:?usage: jest-loop.sh <N> <outdir> [jest args…]}"; out="${2:?usage: jest-loop.sh <N> <outdir> [jest args…]}"
shift 2   # the rest goes to jest, e.g. --cacheDirectory=<scratch>
mkdir -p "$out"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}"
green=0
for i in $(seq 1 "$n"); do
  # Pause between runs (never mid-run): touch <outdir>/PAUSE to hold the loop, remove it to go on.
  while [ -e "$out/PAUSE" ]; do sleep 5; done
  start=$(date +%s)
  npx jest --maxWorkers=2 --silent "$@" --json --outputFile="$out/run-$i.json" >"$out/run-$i.log" 2>&1
  rc=$?
  tally=$(node -e 'const r=require(process.argv[1]);console.log(`${r.numPassedTests} passed, ${r.numFailedTests} failed, ${r.numPendingTests} skipped`)' "$out/run-$i.json" 2>/dev/null || echo "no json")
  echo "run $i/$n: rc=$rc $tally ($(( $(date +%s) - start ))s)" | tee -a "$out/tally.txt"
  if [ "$rc" -ne 0 ]; then
    echo "RED at run $i after $green green; read $out/run-$i.json" | tee -a "$out/tally.txt"
    exit 1
  fi
  green=$((green + 1))
done
echo "GREEN: $green/$n consecutive" | tee -a "$out/tally.txt"
