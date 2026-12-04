#!/bin/sh
# One command to get the demo running, from nothing or from a stopped cluster.
# Safe to re-run: every step skips what is already in place.
set -e
cd "$(dirname "$0")/.."

# 1. Cluster: restart the stopped node, or create it.
if kind get clusters 2>/dev/null | grep -qx bdi; then
  docker start bdi-control-plane >/dev/null
else
  kind create cluster --config kind.yaml
fi
kubectl config use-context kind-bdi >/dev/null
echo "Waiting for the cluster..."
until kubectl get nodes >/dev/null 2>&1; do sleep 2; done
kubectl wait --for=condition=Ready node --all --timeout=180s >/dev/null

# 2. API image: build (cached when unchanged) and load into the node. A new
#    image under the same tag needs a restart to be picked up.
docker build -q -t global-api:demo global-api >/dev/null
if kind load docker-image global-api:demo --name bdi 2>&1 | grep -q "loading"; then
  kubectl get deploy global-api >/dev/null 2>&1 && kubectl rollout restart deploy/global-api >/dev/null
fi

# 3. Secrets (kept if they already exist).
scripts/secrets.sh

# 4. Argo CD, then the app it syncs from GitHub.
if ! kubectl get ns argocd >/dev/null 2>&1; then
  kubectl create namespace argocd
  kubectl apply -n argocd --server-side --force-conflicts \
    -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml >/dev/null
fi
kubectl -n argocd rollout status deploy/argocd-server --timeout=300s >/dev/null
kubectl apply -f argocd/application.yaml >/dev/null

# 5. Wait for the API (Argo creates it on first sync).
echo "Waiting for the API..."
until kubectl get deploy global-api >/dev/null 2>&1; do sleep 3; done
kubectl rollout status deploy/global-api --timeout=300s >/dev/null
until curl -sf http://127.0.0.1:8001/api/health >/dev/null; do sleep 2; done

# 6. Argo CD UI, in the background (scripts/down.sh stops it).
pkill -f "^kubectl -n argocd port-forward" 2>/dev/null || true
nohup kubectl -n argocd port-forward svc/argocd-server 8080:443 >/dev/null 2>&1 &

echo
echo "API      http://127.0.0.1:8001/api/health"
echo "Argo CD  https://localhost:8080  (admin / $(kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d))"
