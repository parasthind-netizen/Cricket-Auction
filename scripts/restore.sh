#!/usr/bin/env bash
# Restore a backup made by scripts/backup.sh into this Compose deployment.
# DESTRUCTIVE: replaces the current database and uploaded media.
#
#   ./scripts/restore.sh /var/backups/techsara-auction/20261201T101500Z [--yes]
#
# Works on a clean server too: clone the repo, create .env (same APP_ENCRYPTION_KEY
# if audience links should keep working), `docker compose build`,
# `docker compose up -d db`, then run this script.
# On start-up the API/worker recovery barrier pauses any auction that was LIVE
# in the backup, so nothing is sold automatically after a restore.
set -euo pipefail
cd "$(dirname "$0")/.."

SRC=${1:-}
[ -n "$SRC" ] && [ -d "$SRC" ] || { echo "usage: $0 <backup-dir> [--yes]" >&2; exit 2; }
for f in db.dump uploads.tgz SHA256SUMS; do [ -f "$SRC/$f" ] || { echo "missing $SRC/$f" >&2; exit 2; }; done

echo "[restore] verifying checksums"
(cd "$SRC" && sha256sum -c SHA256SUMS)

if [ "${2:-}" != "--yes" ]; then
  read -r -p "This REPLACES the current database and uploads with $SRC. Type RESTORE to continue: " answer
  [ "$answer" = "RESTORE" ] || { echo "aborted"; exit 1; }
fi

echo "[restore] stopping api and worker"
docker compose stop api worker || true
docker compose up -d db
until docker compose exec -T db sh -c 'pg_isready -U "$POSTGRES_USER" -d postgres' >/dev/null 2>&1; do sleep 1; done

echo "[restore] recreating database"
docker compose exec -T db sh -c 'dropdb -U "$POSTGRES_USER" --if-exists --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges --exit-on-error' < "$SRC/db.dump"

echo "[restore] restoring uploads"
docker compose run --rm --no-deps -T --entrypoint sh api -c 'find /data/uploads -mindepth 1 -delete && tar -C /data/uploads -xzf -' < "$SRC/uploads.tgz"

echo "[restore] applying any newer migrations and starting services"
docker compose run --rm migrate
docker compose up -d api worker caddy
echo "[restore] done. Sign in, open Live Control and review any recovery-paused auction before resuming."
