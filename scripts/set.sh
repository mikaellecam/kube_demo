#!/bin/sh
# Temporary chart overrides on the Argo CD app, for test runs (no commit):
#   scripts/set.sh api.replicas=3 redis.enabled=true
#   scripts/set.sh                      # back to the values in git
# Waits until Argo has synced and every pod is ready.
set -e
params=""
for kv in "$@"; do params="$params{\"name\":\"${kv%%=*}\",\"value\":\"${kv#*=}\"},"; done
kubectl -n argocd patch app bdi --type merge -p "{\"spec\":{\"source\":{\"helm\":{\"parameters\":[${params%,}]}}}}" >/dev/null
sleep 5
until [ "$(kubectl -n argocd get app bdi -o jsonpath='{.status.sync.status} {.status.health.status}')" = "Synced Healthy" ]; do sleep 2; done
kubectl rollout status deploy/global-api --timeout=300s >/dev/null
kubectl get deploy redis >/dev/null 2>&1 && kubectl rollout status deploy/redis --timeout=120s >/dev/null
kubectl get pods --no-headers | awk '{print "  " $1, $3}'
