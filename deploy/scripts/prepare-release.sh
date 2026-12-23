#!/usr/bin/env bash
# Run in a clean, independently reviewed Linux checkout. Output stays outside Git.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
sha=${1:?approved main SHA}
policy=${APPROVAL_POLICY:-independent}
[[ "$policy" == "independent" || "$policy" == "founder" ]]
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$(git rev-parse HEAD)" == "$sha" ]]
[[ "$(git symbolic-ref HEAD)" == refs/heads/main ]]
if [[ "$policy" == "independent" ]]; then
  [[ "$(git rev-parse origin/main)" == "$sha" ]]
fi
changes=$(git status --porcelain --untracked-files=all)
[[ -z "$changes" ]]
[[ ${NODE_BASE:?} =~ ^node:22-bookworm-slim@sha256:[a-f0-9]{64}$ ]]
[[ ${DEBIAN_SNAPSHOT:?} =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
APPROVAL_POLICY="$policy" node deploy/scripts/review-release.mjs "$sha"
out=${RELEASE_ROOT:?absolute private directory outside the checkout}/$sha
[[ "$out" == /* && "$(realpath -m "$out")/" != "$PWD/"* ]]
mkdir -m 700 "$out"
src=$out/source
pkg=$out/package
mkdir -p "$src" "$pkg/deploy"
git archive "$sha" app/{assets,src,package.json,package-lock.json,app.json,tsconfig.json} \
  backend/{package.json,package-lock.json,tsconfig.json,prisma,src} deploy/release.Dockerfile \
  deploy/{docker-compose.yml,Caddyfile,scripts/deploy.sh,scripts/backup-release.sh,scripts/rollback.sh,scripts/meta-readonly.cjs,scripts/validate_runtime_env.py} | tar -xf - -C "$src"
[[ -z "$(find "$src" \( -type l -o -name '.env*' \) -print -quit)" ]]
cp -R "$src/deploy/." "$pkg/deploy/"
cp -R "$src/backend/prisma/migrations" "$pkg/"
epoch=$(git show -s --format=%ct "$sha")
tag=seysend-prod-backend:$sha
if docker image inspect "$tag" >/dev/null 2>&1; then echo "Tag already in use"; exit 1; fi
printf '%s\n' "$sha" > "$pkg/RELEASE"
{
  printf '%s\n' "$NODE_BASE" "$DEBIAN_SNAPSHOT" "$epoch" "linux/amd64" "policy=$policy"
  if [[ "$policy" == "founder" ]]; then
    printf 'independent_pr_review=false\nfounder_attestation_sha256=%s\n' "$(sha256sum "$FOUNDER_ATTESTATION" | cut -d' ' -f1)"
  else
    printf 'independent_pr_review=true\nreviewer=%s\n' "${RELEASE_REVIEWER:?}"
  fi
  docker buildx version
  docker version --format '{{.Server.Version}}'
  (cd "$src" && sha256sum {backend,app}/package-lock.json deploy/release.Dockerfile)
} > "$pkg/BUILD"
build() {
  docker buildx build -f "$src/deploy/release.Dockerfile" --platform linux/amd64 --provenance=false \
    --build-arg "NODE_BASE=$NODE_BASE" --build-arg "DEBIAN_SNAPSHOT=$DEBIAN_SNAPSHOT" \
    --build-arg "SOURCE_DATE_EPOCH=$epoch" "$@" "$src"
}
build --target export --output "type=local,dest=$pkg/deploy/web"
test -s "$pkg/deploy/web/index.html"
build --target runtime --load --label "org.opencontainers.image.revision=$sha" -t "$tag"
docker run --rm --network none "$tag" node -e 'require("@prisma/client");require("fs").accessSync("dist/src/startTemplateWorker.js")'
docker image inspect --format '{{.Id}}' "$tag" > "$pkg/IMAGE_ID"
docker image save --output "$pkg/backend.tar" "$tag"
APPROVAL_POLICY="$policy" node deploy/scripts/review-release.mjs "$sha"
verifier="$PWD/deploy/scripts/release_integrity.py"
cd "$out"
python3 -I "$verifier" build
sha256sum messenger.tar.gz > messenger.sha256
printf 'Unsigned candidate %s\n' "$out"
