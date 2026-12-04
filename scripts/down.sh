#!/bin/sh
# Stops the demo. Everything (DB data, Argo CD, secrets) survives inside the
# stopped node, and scripts/up.sh brings it back.
#   --delete   remove the cluster instead: all data is lost, up.sh rebuilds it.
set -e
pkill -f "^kubectl -n argocd port-forward" 2>/dev/null || true
if [ "$1" = "--delete" ]; then
  kind delete cluster --name bdi
else
  docker stop bdi-control-plane >/dev/null && echo "Stopped (scripts/up.sh to restart)."
fi
