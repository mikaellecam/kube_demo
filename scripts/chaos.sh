#!/bin/sh
# Runs the visitor load test and breaks something 20 s in:
#   pod      delete one API pod (what a node drain or eviction does)
#   redis    delete the Redis pod (needs redis.enabled)
#   rollout  restart the API deployment (what every deploy does)
# The load (default 30 visitors/s, ~180 req/s) is well under 3 replicas'
# capacity, so any KO in the report comes from the failure, not from load.
# Exit code is Gatling's: non-zero when errors exceed maxErrorPct (1%).
set -e
case "$1" in
  pod) act() { kubectl delete pod "$(kubectl get pod -l app=global-api -o name | head -1 | cut -d/ -f2)" --wait=false; } ;;
  redis) act() { kubectl delete pod -l app=redis --wait=false; } ;;
  rollout) act() { kubectl rollout restart deploy/global-api; } ;;
  *) echo "usage: $0 pod|redis|rollout [rate=30]"; exit 1 ;;
esac
shift
(sleep 20 && echo ">>> chaos: $(act)") &
cd "$(dirname "$0")/../gatling"
npx gatling run --typescript --simulation load rate=30 duration=60 maxP95=1000 "$@"
