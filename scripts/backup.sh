#!/usr/bin/env bash
# Backup PostgreSQL and uploaded media for the Docker Compose deployment.
#
#   ./scripts/backup.sh               # writes $BACKUP_DIR/<UTC timestamp>/
#
# Output: db.dump (pg_dump custom format), uploads.tgz, meta.txt, SHA256SUMS.
# Retention: deletes backup folders older than BACKUP_RETENTION_DAYS.
# Optional off-host copy: set BACKUP_S3_URI (uses the EC2 instance IAM role via the AWS CLI).
#
# Schedule every 6 hours (as the deploy user, from the repository directory):
#   15 */6 * * * cd /opt/techsara-auction && ./scripts/backup.sh >> /var/log/techsara-auction-backup.log 2>&1
# Before and after the event, also run it manually.
set -euo pipefail
cd "$(dirname "$0")/.."

env_get() { # read KEY from .env without executing it
  local v
  v=$(grep -E "^$1=" .env 2>/dev/null | tail -n1 | cut -d= -f2- || true)
  printf '%s' "${!1:-$v}"
}

BACKUP_DIR=$(env_get BACKUP_DIR); BACKUP_DIR=${BACKUP_DIR:-/var/backups/techsara-auction}
RETENTION=$(env_get BACKUP_RETENTION_DAYS); RETENTION=${RETENTION:-14}
S3_URI=$(env_get BACKUP_S3_URI)
TS=$(date -u +%Y%m%dT%H%M%SZ)
DEST="$BACKUP_DIR/$TS"
mkdir -p "$DEST"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true

echo "[backup] database -> $DEST/db.dump"
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges' > "$DEST/db.dump"

echo "[backup] uploads -> $DEST/uploads.tgz"
docker compose run --rm --no-deps -T --entrypoint tar api -C /data/uploads -czf - . > "$DEST/uploads.tgz"

{
  echo "created_utc=$TS"
  echo "git_ref=$(git rev-parse HEAD 2>/dev/null || echo unknown)"
  echo "app_version=$(env_get APP_VERSION)"
  echo "migrations=$(ls prisma/migrations | grep -v migration_lock | tr '\n' ' ')"
} > "$DEST/meta.txt"
(cd "$DEST" && sha256sum db.dump uploads.tgz meta.txt > SHA256SUMS)
[ -s "$DEST/db.dump" ] || { echo "[backup] ERROR: empty database dump" >&2; exit 1; }
echo "[backup] ok: $(du -sh "$DEST" | cut -f1)"

if [ -n "$S3_URI" ]; then
  echo "[backup] copying to $S3_URI/$TS/"
  aws s3 cp --recursive --only-show-errors "$DEST" "$S3_URI/$TS/"
fi

find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*Z' -mtime +"$RETENTION" -print -exec rm -rf {} +
