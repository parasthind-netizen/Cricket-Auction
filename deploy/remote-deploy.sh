#!/usr/bin/env bash
# Runs ON the EC2 host (called by CI over SSH). Usage: remote-deploy.sh <image:tag>
# Backs up the DB, pulls the new image, migrates, restarts, waits for /api/ready.
# On failure it rolls back to the previous image (migrations are forward-only).
set -euo pipefail
cd /opt/cricket

NEW_IMAGE="$1"
PREV_IMAGE="$(cat .current-image 2>/dev/null || true)"
compose() { IMAGE="$IMAGE" docker compose "$@"; }

if [[ -n "${GHCR_TOKEN:-}" ]]; then
  echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null
fi

# Pre-deploy backup (only if the DB is already running).
if docker compose ps --status running --services 2>/dev/null | grep -qx db; then
  mkdir -p backups
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  IMAGE="${PREV_IMAGE:-$NEW_IMAGE}" docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "backups/predeploy-$ts.dump"
  echo "backup: backups/predeploy-$ts.dump"
  ls -1t backups/*.dump | tail -n +15 | xargs -r rm -f
fi

IMAGE="$NEW_IMAGE"
compose pull migrate
APP_VERSION="${NEW_IMAGE##*:}" compose up -d --remove-orphans

echo "waiting for /api/ready ..."
for i in $(seq 1 60); do
  if compose exec -T api node -e "fetch('http://127.0.0.1:3000/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo "$NEW_IMAGE" > .current-image
    echo "deployed $NEW_IMAGE"
    docker image prune -af --filter "until=72h" >/dev/null || true
    exit 0
  fi
  sleep 3
done

echo "NOT READY — logs:"; compose logs --tail=80 migrate api worker || true
if [[ -n "$PREV_IMAGE" ]]; then
  echo "rolling back to $PREV_IMAGE"
  IMAGE="$PREV_IMAGE" docker compose up -d --no-deps api worker
fi
exit 1
