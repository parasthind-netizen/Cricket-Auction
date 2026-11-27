#!/usr/bin/env bash
# Deploy a git ref (tag/branch/commit) on the EC2 host, or roll back the code.
#
#   ./scripts/deploy.sh v1.2.0          # backup, checkout, build, migrate, restart
#   ./scripts/deploy.sh --rollback      # redeploy the previously deployed ref (code only)
#
# Database migrations are FORWARD-ONLY. A code rollback does not undo a migration;
# if a migration itself must be undone, restore the pre-deploy backup that this
# script takes automatically (scripts/restore.sh). Never runs destructive resets.
# Pause any live auction before deploying: restarting services recovery-pauses it anyway.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .deploy

ROLLBACK=false
if [ "${1:-}" = "--rollback" ]; then
  ROLLBACK=true
  REF=$(cat .deploy/previous-ref 2>/dev/null || true)
  [ -n "$REF" ] || { echo "no previous deployment recorded" >&2; exit 2; }
  echo "[deploy] ROLLING BACK code to $REF (migrations are not reversed)"
else
  REF=${1:-}
  [ -n "$REF" ] || { echo "usage: $0 <git-ref> | --rollback" >&2; exit 2; }
fi

CURRENT=$(git rev-parse HEAD)

if [ "${SKIP_BACKUP:-}" != "1" ] && [ -n "$(docker compose ps -q --status running db 2>/dev/null)" ]; then
  echo "[deploy] pre-deploy backup"
  ./scripts/backup.sh
fi

git fetch --tags origin
git checkout --detach "$REF"
export APP_VERSION
APP_VERSION=$(git describe --tags --always)
echo "[deploy] building $APP_VERSION"
docker compose build api

docker compose up -d db
if [ "$ROLLBACK" = false ]; then
  echo "[deploy] applying migrations"
  docker compose run --rm migrate
else
  echo "[deploy] WARNING: skipping migrations on rollback. If the newer schema is incompatible, restore the pre-deploy backup."
fi

docker compose up -d --remove-orphans api worker caddy

echo "[deploy] waiting for readiness"
for _ in $(seq 1 45); do
  if docker compose exec -T api node -e "fetch('http://127.0.0.1:3000/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo "$CURRENT" > .deploy/previous-ref
    echo "$APP_VERSION" > .deploy/current-version
    echo "[deploy] $APP_VERSION is ready"
    exit 0
  fi
  sleep 2
done
echo "[deploy] ERROR: API did not become ready. Check: docker compose logs --tail=200 api worker migrate" >&2
exit 1
