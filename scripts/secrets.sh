#!/bin/sh
# Creates the demo Secret with fresh random values. Never committed (public repo).
# Re-running keeps an existing Secret: rotating POSTGRES_PASSWORD would lock the
# API out of an already-initialised database, and FIELD_ENCRYPTION_KEY of its data.
set -e
kubectl get secret bdi-secrets >/dev/null 2>&1 && { echo "bdi-secrets exists, keeping it"; exit 0; }
PG=$(openssl rand -hex 16)
kubectl create secret generic bdi-secrets \
  --from-literal=POSTGRES_PASSWORD="$PG" \
  --from-literal=DATABASE_URL="postgres://bde_global_user:$PG@postgres:5432/bde_global" \
  --from-literal=BETTER_AUTH_SECRET="$(openssl rand -base64 32)" \
  --from-literal=FIELD_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
  --from-literal=MEMBER_CARD_TOKEN_SECRET="$(openssl rand -hex 32)" \
  --from-literal=AUTHENTIK_CLIENT_SECRET=demo
