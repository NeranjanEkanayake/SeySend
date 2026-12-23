#!/usr/bin/env bash
# Manual unsigned production deployment (operator explicitly accepts unsigned release risk).
# Retains SHA-256 archive verification, pre-deployment backup verification, strict WA_GRAPH_VERSION=v26.0
# and disabled template flags validation, repeatable migration prefix validation, Caddy syntax check,
# interactive confirmation, and non-destructive rollback via scripts/rollback.sh.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
sha=$(cat ../RELEASE)
[[ -t 0 && "$sha" =~ ^[a-f0-9]{40}$ && "${1:-}" == "$sha" ]]
[[ "$(pwd -P)" == "/opt/seysend/releases/$sha/package/deploy" ]]
runtime=$(realpath -e ../../runtime)
[[ "$runtime" == "/opt/seysend/releases/$sha/runtime" ]]
[[ -z "${COMPOSE_FILE:-}${COMPOSE_PROJECT_NAME:-}${COMPOSE_PROFILES:-}" ]]

# Verify SHA-256 of uploaded release archive
(cd ../.. && sha256sum --check --strict --quiet messenger.sha256)

backup=/var/backups/seysend/$sha
old=$(cat "$backup/previous")
if [[ "$old" == "/opt/seysend/prod/deploy" ]]; then
  old_env="$old"
elif [[ "$old" =~ ^/opt/seysend/releases/[0-9a-f]{40}/package/deploy$ ]]; then
  old_env=$(cat "$backup/previous_env")
  [[ "$old_env" == "$(realpath -e "$old/../../runtime")" ]]
else
  echo "Unexpected previous production deploy directory: $old"
  exit 1
fi

[[ -d /opt/seysend/prod/deploy/downloads ]]
cmp -s "$old_env/.env" "$runtime/.env"
python3 -I scripts/validate_runtime_env.py --env "$old_env/backend.env" "$runtime/backend.env"
(cd "$backup" && sha256sum --check --strict --quiet SHA256SUMS)
for f in "$runtime/.env" "$runtime/backend.env"; do
  [[ -f "$f" && ! -L "$f" && "$(stat -c %h "$f")" == 1 ]]
done

export SEYSEND_RELEASE="$sha"
stack() { docker compose --env-file "$runtime/.env" -f docker-compose.yml -p seysend "$@"; }
stack config --quiet
stack config --format json | python3 -c '
import json,sys
services=json.load(sys.stdin)["services"]
for name in ("api","worker"):
    env=services[name]["environment"]
    if env.get("NODE_ENV", "production") != "production" or env.get("STORAGE_DRIVER") != "s3":
        sys.exit("Expected production, Spaces and no active pilot")
    if env.get("WA_GRAPH_VERSION") != "v26.0":
        sys.exit("Expected effective WA_GRAPH_VERSION=v26.0")
    for key in ("MANAGEMENT","SUBMISSION","STATUS_SYNC","STATUS_WEBHOOK"):
        if env.get("TEMPLATE_"+key+"_ENABLED","false")!="false":
            sys.exit("Expected all template switches off")
'

worker=$(stack --profile templates ps -aq template-worker)
[[ -z "$worker" ]]
for s in api worker caddy postgres redis; do
  id=$(stack ps -q "$s")
  [[ -n "$id" && "$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$id")" == "$old" ]]
  if [[ "$s" == postgres || "$s" == redis ]]; then
    [[ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" == healthy ]]
  else
    image=$(cat "$backup/$s.id")
    [[ "$(docker inspect -f '{{.Image}}' "$id")" == "$image" ]]
    [[ "$(docker image inspect -f '{{.Id}}' "seysend-rollback-$s:$sha")" == "$image" ]]
  fi
done

volume() { docker inspect -f '{{range .Mounts}}{{if eq .Destination "'"$2"'"}}{{.Name}}{{end}}{{end}}' "$(stack ps -q "$1")"; }
[[ "$(volume postgres /var/lib/postgresql/data)" == seysend_pgdata ]]
[[ "$(volume redis /data)" == seysend_redisdata ]]
[[ "$(volume api /data/media)" == seysend_media ]]

caddy=$(cat "$backup/caddy.id")
[[ "$(docker image inspect -f '{{.Id}}' caddy:2-alpine)" == "$caddy" ]]
docker run --rm --network none -e DOMAIN=validation.invalid -e ACME_EMAIL=validation@example.org \
  -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" "$caddy" caddy validate --config /etc/caddy/Caddyfile

# Validate applied DB migrations are an exact checksum-verified prefix of package migrations
stack exec -T postgres psql -XAt -v ON_ERROR_STOP=1 -U seysend -d seysend -c \
  "SELECT migration_name,checksum,finished_at IS NOT NULL AND rolled_back_at IS NULL FROM _prisma_migrations ORDER BY migration_name" |
  python3 -I scripts/validate_runtime_env.py --migrations ../backend/prisma/migrations

tag=seysend-prod-backend:$sha
if docker image inspect "$tag" >/dev/null 2>&1; then
  echo "Tag $tag already exists. Stop and investigate."
  exit 1
fi

read -r -p "Confirm backup verified and unsigned manual deploy authorized. Type deploy $sha: " answer
[[ "$answer" == "deploy $sha" ]]

docker build --label "org.opencontainers.image.revision=$sha" -t "$tag" ../backend
stack run --pull never --rm --no-deps api node node_modules/prisma/build/index.js migrate deploy
stack run --pull never --rm --no-deps api node node_modules/prisma/build/index.js migrate status
stack up -d --pull never --no-deps --no-build --wait --wait-timeout 150 api worker
stack up -d --pull never --no-deps --no-build --force-recreate --wait caddy
stack ps
