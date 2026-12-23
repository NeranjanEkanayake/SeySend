#!/usr/bin/env bash
# Use the verified script on the VPS. Keep this directory on encrypted storage.
# Supports both initial production dir (/opt/seysend/prod/deploy) and
# subsequent versioned releases (/opt/seysend/releases/<sha>/package/deploy).
set -euo pipefail
umask 077
sha=${1:?reviewed SHA}
[[ "$sha" =~ ^[0-9a-f]{40}$ && -t 0 ]]
old=$(realpath -e "${2:?current production deploy directory}")
if [[ "$old" == "/opt/seysend/prod/deploy" ]]; then
  old_env="$old"
elif [[ "$old" =~ ^/opt/seysend/releases/[0-9a-f]{40}/package/deploy$ ]]; then
  old_env=$(realpath -e "$old/../../runtime")
else
  echo "Unexpected previous production deploy directory: $old"
  exit 1
fi
downloads=/opt/seysend/prod/deploy/downloads
dest=/var/backups/seysend/$sha
cd "$old"
stack() { docker compose --env-file "$old_env/.env" -p seysend -f docker-compose.yml "$@"; }
for f in Caddyfile docker-compose.yml web/index.html; do test -e "$f"; done
for f in "$old_env/.env" "$old_env/backend.env" "$downloads"; do test -e "$f"; done
for s in api worker caddy postgres redis; do
  id=$(stack ps -q "$s")
  [[ -n "$id" && "$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$id")" == "$old" ]]
done
read -r -p "Confirm current project, capacity and encrypted destination. Type backup $sha: " answer
[[ "$answer" == "backup $sha" ]]
mkdir -m 700 "$dest"
printf '%s\n' "$old" > "$dest/previous"
printf '%s\n' "$old_env" > "$dest/previous_env"
echo 'services:' > "$dest/rollback.yaml"
for s in api worker caddy; do
  image=$(docker inspect -f '{{.Image}}' "$(stack ps -q "$s")")
  tag=seysend-rollback-$s:$sha
  if docker image inspect "$tag" >/dev/null 2>&1; then exit 1; fi
  docker image tag "$image" "$tag"
  printf '  %s:\n    image: %s\n' "$s" "$tag" >> "$dest/rollback.yaml"
  printf '%s\n' "$image" > "$dest/$s.id"
done
docker image save -o "$dest/images.tar" seysend-rollback-{api,worker,caddy}:"$sha"
stack exec -T postgres pg_dump -Fc -U seysend seysend > "$dest/db.dump"
stack exec -T postgres pg_dumpall -U seysend --globals-only > "$dest/globals.sql"
stack exec -T postgres pg_restore -l < "$dest/db.dump" > /dev/null
stack exec -T redis sh -ec 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --rdb -' > "$dest/redis.rdb"
test "$(head -c 5 "$dest/redis.rdb")" = REDIS
stack exec -T api tar -C /data/media -cf - . > "$dest/media.tar"
tar -chf "$dest/config.tar" -C "$old_env" .env backend.env -C "$old" Caddyfile docker-compose.yml web -C /opt/seysend/prod/deploy downloads
cd "$dest"
sha256sum -- * > SHA256SUMS
echo "Local snapshot complete. Finish Spaces, offsite verification and rehearsal before release."
