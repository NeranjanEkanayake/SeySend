#!/usr/bin/env bash
# Initial disabled rollout or post-disable rollback. Retain the database, queues, media and all newer writes.
set -euo pipefail
sha=${1:?installed SHA}
[[ -t 0 && "$sha" =~ ^[a-f0-9]{40}$ && -z "${COMPOSE_PROFILES:-}" ]]
backup=/var/backups/seysend/$sha
(cd "$backup" && sha256sum --check --strict --quiet SHA256SUMS)
old=$(cat "$backup/previous")
old_env=$(if [[ -f "$backup/previous_env" ]]; then cat "$backup/previous_env"; else printf '%s' "$old"; fi)
cd "$old"
cmp <(tar -xOf "$backup/config.tar" docker-compose.yml) docker-compose.yml
cmp -s <(tar -xOf "$backup/config.tar" Caddyfile) Caddyfile
for f in .env backend.env; do cmp -s <(tar -xOf "$backup/config.tar" "$f") "$old_env/$f"; done
for s in api worker caddy; do
  [[ "$(docker image inspect -f '{{.Id}}' "seysend-rollback-$s:$sha")" == "$(cat "$backup/$s.id")" ]]
done
stack() { docker compose --env-file "$old_env/.env" -p seysend -f docker-compose.yml -f "$backup/rollback.yaml" "$@"; }
pending=$(docker ps -q --filter label=com.docker.compose.project=seysend --filter label=com.docker.compose.service=template-worker)
[[ -z "$pending" ]]
for s in postgres redis; do
  [[ "$(docker inspect -f '{{.State.Health.Status}}' "$(stack ps -q "$s")")" == healthy ]]
done
read -r -p "Confirm disabled rollout and unchanged data services. Type rollback $sha: " answer
[[ "$answer" == "rollback $sha" ]]
stack up -d --no-deps --no-build --pull never --wait --wait-timeout 150 api worker
stack up -d --no-deps --no-build --pull never --force-recreate --wait caddy
stack ps
