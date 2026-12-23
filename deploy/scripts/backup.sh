#!/usr/bin/env bash
# Nightly backup of the database and media bucket, copied off the server with rclone.
# Install as cron (as the deploy user):
#   0 2 * * * /opt/seysend/prod/deploy/scripts/backup.sh >> /var/log/seysend-backup.log 2>&1
# Configure an off-site rclone remote first (e.g. Cloudflare R2 / Backblaze B2): `rclone config`
set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/opt/seysend/prod/deploy}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/seysend}"
RCLONE_REMOTE="${RCLONE_REMOTE:-offsite:seysend-backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date +%Y-%m-%d_%H%M)"

mkdir -p "$BACKUP_DIR"
cd "$DEPLOY_DIR"

echo "[$(date)] Dumping database"
docker compose -p seysend exec -T postgres pg_dump -U seysend -Fc seysend > "$BACKUP_DIR/db-$STAMP.dump"

echo "[$(date)] Archiving media volume"
docker run --rm -v seysend_media:/data:ro -v "$BACKUP_DIR":/backup alpine \
  tar czf "/backup/media-$STAMP.tar.gz" -C /data .

chmod 600 "$BACKUP_DIR"/*
find "$BACKUP_DIR" -type f -mtime +"$KEEP_DAYS" -delete

if rclone listremotes | grep -q "^${RCLONE_REMOTE%%:*}:"; then
  echo "[$(date)] Uploading to $RCLONE_REMOTE"
  rclone copy "$BACKUP_DIR" "$RCLONE_REMOTE" --max-age 26h
else
  echo "[$(date)] WARNING: rclone remote not configured; backups are only on this server"
fi
echo "[$(date)] Backup complete"
