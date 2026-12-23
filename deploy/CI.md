# SeySend manual production release

**Hold installation until independent review and explicit operator approval of the exact release.** This procedure targets an independent Ubuntu Linux amd64 production VM running Compose project `seysend` and `STORAGE_DRIVER=s3` (DigitalOcean Spaces) or `local`. Capacity must be measured on the target host before rollout.

Run the blocks separately, in order, in Bash with `set -euo pipefail` and `umask 077`. Replace uppercase placeholders from verified records. Use an isolated Linux or WSL2 build machine with Git, Python 3.12, Node 22, GitHub CLI, GnuPG, Linux Docker Buildx, GNU tar and gzip. Use an authorized VPS operator with Docker, Compose v2, Python 3.12, GNU utilities, age, gpgv and access to the protected backup location. Confirm `docker context show` is the intended **local** daemon on each host. Never enable command tracing, dump container environments, paste tokens, or display expanded Compose configuration. Rehearse these commands before the window. Do not proceed past a failed check.

The release uses no Actions jobs, artifacts or credits. GitHub CLI checks review metadata only. The initial production Compose directory is `/opt/seysend/prod/deploy` and contains `docker-compose.yml`, `.env`, `backend.env`, `downloads`, `web` and `Caddyfile`. Confirm project (`seysend`) and working directory (`/opt/seysend/prod/deploy`) labels on all five containers (`api`, `worker`, `caddy`, `postgres`, `redis`). Stop on a mismatch. Preserve existing Docker volumes (`seysend_pgdata`, `seysend_redisdata`, `seysend_media`, `seysend_caddy-data`, `seysend_caddy-config`), Spaces settings (`STORAGE_DRIVER=s3`) and existing downloads (`/opt/seysend/prod/deploy/downloads` → `/srv/downloads`). On Windows PowerShell, use `deploy/scripts/release.ps1` (which orchestrates WSL2/Docker Desktop builds, GPG signing, personal SSH upload to `~/seysend-<sha>` outside `/opt/seysend/prod`, verification, and rollback). Set `host=OPERATOR@VERIFIED_HOST` and `personal=/ABSOLUTE/PERSONAL_SSH_KEY` on the workstation. Use a verified `known_hosts` entry.

## 1. Retire remote deployment before any push

The prior authenticated check found a private personal repository, main unprotected, zero environments and HTTP 403 upgrade responses for rulesets and protection. The API omitted the billing plan name. [Private branch protection requires an eligible plan](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches). [Environment approvals on Free, Pro and Team](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) are limited to public repositories. The remote main/uat push workflow was still present at review. The local replacement only offers an optional read-only review check. Leave it disabled. This process uses no Actions minutes.

After authorization, run locally with repository administration access. [GitHub workflow controls](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows) do not cancel an already executing job.

```bash
repo=NeranjanEkanayake/SeySend
wf=release-review.yml
gh workflow disable "$wf" --repo "$repo"
test "$(gh api "repos/$repo/actions/workflows/$wf" --jq .state)" = disabled_manually
gh run list -R "$repo" --workflow "$wf" --limit 100 --json databaseId,status,headSha --jq '.[]|select(.status!="completed")'
# Only for an identified pending automatic deployment, after checking for partial changes
# gh run cancel VERIFIED_RUN_ID -R "$repo"
```

Wait for zero active runs. For an in-progress installation coordinate recovery first. Check previous runs, SSH access, and host integrity. Restrict past worker, proxy and API logs and backups, investigate potential code, personal data and URL token exposure, and rotate affected credentials if warranted. The local logging fix cannot erase prior exposure.

Use the actual account used by the old workflow. Verify the VPS host key out of band via DigitalOcean console before trusting known_hosts. Keep console recovery and two independent personal sessions open. Confirm the matching dedicated public key from the original provisioning record. The helper default filename below is only a hint. If the workflow key is shared, missing, or the fingerprints match, stop key removal and establish independent access with the owner. Never run the old key generator, which prints a private key.

```bash
host=OPERATOR@VERIFIED_HOST
personal="$HOME/.ssh/PERSONAL_KEY"
bot="$HOME/.ssh/seysend-github-deploy.pub"
ssh-keygen -lf "$bot"
ssh-keygen -lf "$personal.pub"
ssh -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -i "$personal" "$host" 'id -un'
# In another terminal repeat with the same personal key, keep both sessions.
```

In the old deploy user's VPS shell, enter **only** the independently verified SHA256 fingerprint of the dedicated public key. Verify the personal key is different and present. This rewrites exactly one matching line even with authorized_keys options. It preserves ownership by running as the file owner and keeps a private recovery copy. Check for other authorized-key sources and other deployment accounts before concluding revocation.

```bash
ssh-keygen -lf "$HOME/.ssh/authorized_keys"
python3 - 'SHA256:DEPLOY_ONLY_FINGERPRINT' 'SHA256:PERSONAL_FINGERPRINT' <<'PY'
import os, pathlib, subprocess, sys, tempfile
p=pathlib.Path.home()/".ssh/authorized_keys"
bot,personal=sys.argv[1:]
if p.is_symlink() or p.stat().st_uid!=os.geteuid() or bot==personal: sys.exit("Stop")
original=p.read_bytes()
lines=original.splitlines(keepends=True)
def fingerprint(line):
    v=subprocess.run(["ssh-keygen","-lf","-"],input=line,capture_output=True)
    return v.stdout.split()[1].decode() if v.returncode==0 else None
keys=[fingerprint(line) for line in lines]
if keys.count(bot)!=1 or personal not in keys: sys.exit("Unverified identities")
with open(p.with_suffix(".before-retirement"),"xb") as f:
    os.fchmod(f.fileno(),0o600)
    f.write(original)
with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as f:
    f.writelines(line for line,key in zip(lines,keys) if key!=bot)
if original!=p.read_bytes(): sys.exit("Concurrent edit")
os.replace(f.name,p)
PY
```

Confirm a fresh personal SSH login before closing any session. If it fails, use the existing session to investigate and restore the personal entry from the private copy. Verify that no other workflows depend on this secret name. Remove only the dedicated repository deployment credential. Leave host, username, personal SSH keys, Git remotes, backup credentials and application secrets untouched.

```bash
gh secret delete DROPLET_SSH_KEY --repo "$repo"
gh secret list --repo "$repo" --json name --jq '.[]|select(.name=="DROPLET_SSH_KEY")'
```

## 2. Independent read-only compatibility check on the existing VPS

Requires separate permission to contact Meta. No installation, service restart or changes to application files are required. Review `deploy/scripts/meta-readonly.cjs` locally and send just that file to a new private directory. Compare its SHA256 through an independent channel. Use the current production deployment directory confirmed from the running container labels. Commands for the local workstation and then the VPS follow.

```bash
sha256sum deploy/scripts/meta-readonly.cjs
ssh -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -i "$personal" "$host" 'mkdir -m700 ~/seysend-check'
scp -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -i "$personal" deploy/scripts/meta-readonly.cjs "$host:seysend-check/"
```

```bash
cd /opt/seysend/prod/deploy
api=$(docker compose -p seysend -f docker-compose.yml ps -q api)
test -n "$api"
test "$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$api")" = "$PWD"
printf '%s  %s\n' VERIFIED_SCRIPT_SHA256 "$HOME/seysend-check/meta-readonly.cjs" | sha256sum -c -
docker exec -i -e NODE_DEBUG= -e NODE_OPTIONS= -e WA_GRAPH_VERSION=v26.0 "$api" node --input-type=commonjs - --read-only < "$HOME/seysend-check/meta-readonly.cjs"
```

This is **real GET-only traffic** using the existing server-side environment in a separate process. No dotenv file sourcing, secret export, command-line token, debug-token URL, response dump, POST or send. Only use the trusted running API on the intended account. A missing configured version uses the application's v26.0 default (override with `-e WA_GRAPH_VERSION=v26.0` when testing against an older container whose `.env` still has `v23.0`). The checker requires the [Graph version response header](https://developers.facebook.com/docs/graph-api/guides/debugging/) to match `v26.0` on every response. It checks WABA identity, configured phone membership through the paginated phone_numbers edge, reported management and messaging grants, paginated existing templates and core fields, observed locales, optional collection fields and one ID detail. Cursors stay on the fixed Graph host, with 100 pages maximum. Run once off peak. Stop on throttling or inconsistency.

Exit 0 means the read checks completed. Exit 1 means stop. Exit 2 means incomplete evidence, including system user permission introspection or an omitted TTL. Review missing scopes and assigned assets in Meta Business Settings without sharing credentials. Record only sanitized counts and results. Existing en, ta, si_LK, en_US or en_GB records prove observations only. Accepted GET parameters and existing 43200 values cannot establish creation rights, approval, effective category, accepted locale, TTL retention for a new definition, delivery expiry or actual messaging permission. Compare [collection](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/) and [detail](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-hsm/) documentation with v26.0 responses. Resolve unknowns first with the [separate authorized test WABA](../backend/meta-test/README.md). Never substitute another locale or retry a submission to investigate.

## 3. Build and sign a reviewed local release

Only after authorization to publish and merge a reviewed PR, use a clean Linux checkout at the exact current main commit. Re-run the [lab and type checks](../TEMPLATE_MANAGEMENT.md#run-the-synthetic-lab) on that exact tree. Resolve all unrelated local edits separately. The script checks current GitHub main via read-only `gh api`, one merged PR and a trusted independent collaborator's approval of its final head before merge. A direct push or unresolved change request fails. The independent signer must also review the entire delta from the last deployed commit, including previous unprotected changes, builder, lockfiles, generated assets, destinations and resulting image. Never use an arbitrary reviewer supplied by a candidate author.

```bash
set -euo pipefail
umask 077
git fetch origin main
sha=APPROVED_FULL_40_CHARACTER_MAIN_SHA
git show --no-patch --format=fuller "$sha"
test "$(git rev-parse HEAD)" = "$sha"
test "$(git symbolic-ref HEAD)" = refs/heads/main
test -z "$(git status --porcelain --untracked-files=all)"
python3 -B backend/lab/release_integrity_test.py
sha256sum deploy/scripts/release_integrity.py
git diff --stat PREVIOUS_DEPLOYED_SHA "$sha"
docker buildx imagetools inspect node:22-bookworm-slim
export RELEASE_REVIEWER=TRUSTED_REVIEWER_GITHUB_LOGIN
export NODE_BASE=node:22-bookworm-slim@sha256:REVIEWED_64_HEX_DIGEST
export DEBIAN_SNAPSHOT=REVIEWED_UTC_TIMESTAMP
export RELEASE_ROOT="$HOME/seysend-builds"
mkdir -p -m700 "$RELEASE_ROOT"
bash deploy/scripts/prepare-release.sh "$sha"
cd "$RELEASE_ROOT/$sha"
sha256sum -c messenger.sha256
cat package/BUILD package/IMAGE_ID
```

Use a recent pre-approved Debian and security snapshot timestamp in YYYYMMDDTHHMMSSZ format. Record the Node image digest and builder versions with the approval. Rebuild on a clean builder using identical inputs. The archive uses Git sources, npm ci, fixed architecture, signed Debian archives, [commit timestamp](https://docs.docker.com/build/ci/github-actions/reproducible-builds/), normalized tar and same-origin web export without dotenv. It excludes all application env files. Check the output for unexpected content, dependencies, secrets and URLs. Compare web file hashes and runtime filesystem, investigate differences. Expo, BuildKit, downloaded engines and Docker image archive metadata can vary. Byte-identical rebuilds are unproven. Promote the exact signed bytes once. No rebuild or pull is required on the VPS.

On the independent approver's trusted machine verify the candidate, revision label, migrations, package and tar contents. Confirm the database migration rehearsal below before authorizing installation. Use a dedicated signing key held outside GitHub and the build host. Pre-provision the public key on the VPS through a separate trusted channel, verify its complete fingerprint in person or out of band and keep only this approver in the root-owned keyring. Never ship a trusted keyring inside the package.

```bash
# Approver machine. Send only the exported public key via the separate trusted channel.
gpg --fingerprint APPROVER_FULL_FINGERPRINT
gpg --export APPROVER_FULL_FINGERPRINT > release-approvers.gpg
test -s release-approvers.gpg
sha256sum release-approvers.gpg
sha=APPROVED_FULL_40_CHARACTER_MAIN_SHA
sha256sum -c messenger.sha256
tar -tzf messenger.tar.gz
test "$(tar -xOf messenger.tar.gz RELEASE)" = "$sha"
printf '%s %s\n' "$sha" "$(sha256sum messenger.tar.gz | cut -d' ' -f1)" > approval.txt
gpg --local-user APPROVER_FULL_FINGERPRINT --output approval.txt.sig --detach-sign approval.txt
gpg --verify approval.txt.sig approval.txt
```

The archive contains a canonical FILES mapping of each payload path to SHA-256. The detached signature covers the exact expected commit and compressed archive digest, including FILES. Keep the reviewed verifier and keyring outside the archive. The signer records the verifier SHA-256 independently from the reviewed commit. On the workstation set repo to the absolute reviewed source directory. Transfer from the operator workstation with personal SSH access. Use a fresh directory and a trusted host key. Run signing and final install consent as separate steps. The signature authenticates the candidate for rehearsal and does not authorize installation by itself.

```bash
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
ssh -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -i "$personal" "$host" "mkdir -m700 seysend-$sha"
scp -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -i "$personal" messenger.tar.gz approval.txt approval.txt.sig "$repo/deploy/scripts/release_integrity.py" "$host:seysend-$sha/"
```

On the VPS use a privileged operator shell. Set `incoming` to the absolute uploaded directory. Keep the extracted package private and root-controlled. No script from the package runs before signature and digest verification.

```bash
set -euo pipefail
umask 077
sha=INDEPENDENTLY_CONFIRMED_40_CHARACTER_SHA
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
incoming=/ABSOLUTE/OPERATOR/HOME/seysend-$sha
dir=/opt/seysend/releases/$sha
old=/opt/seysend/prod/deploy
backup=/var/backups/seysend/$sha
test "$(uname -m)" = x86_64
df -h / /var/lib/docker /opt /var/backups
docker stats --no-stream $(docker ps -q --filter label=com.docker.compose.project=seysend)
docker compose -p seysend -f "$old/docker-compose.yml" ps
test -f "$old/.env" && test -f "$old/backend.env"
test -d "$old/downloads"
# First provisioning only. Confirm the public key file digest with the approver out of band.
install -d -o root -g root -m700 /etc/seysend
keyring=/etc/seysend/release-approvers.gpg
if ! test -e "$keyring"; then
  install -o root -g root -m600 /SECURE/INDEPENDENT/release-approvers.gpg "$keyring"
fi
printf '%s  %s\n' INDEPENDENT_PUBLIC_KEYRING_SHA256 "$keyring" | sha256sum -c -
verifier=/etc/seysend/release_integrity.py
if ! test -e "$verifier"; then
  install -o root -g root -m600 "$incoming/release_integrity.py" "$verifier"
fi
for trusted in "$keyring" "$verifier"; do
  [[ -f "$trusted" && ! -L "$trusted" && "$(stat -c %u:%a "$trusted")" == 0:600 ]]
done
printf '%s  %s\n' INDEPENDENTLY_VERIFIED_VERIFIER_SHA256 "$verifier" | sha256sum -c -
docker system df
free -h
nproc
install -d -m700 /opt/seysend/releases /var/backups/seysend
mkdir -m700 "$dir"
cd "$dir"
install -m600 "$incoming"/{messenger.tar.gz,approval.txt,approval.txt.sig} .
python3 -I "$verifier" extract "$sha"
python3 -I "$verifier" verify "$sha"
```

Use a fresh verifier path on first provisioning only. If already provisioned, skip installation and verify its digest and root ownership. Never replace an existing verifier from an untrusted upload. Each check verifies the signature, approved digest, canonical tar entries, manifest, embedded SHA and exact filesystem inventory. Only new private staging directories are written during extraction. On failure stop, preserve evidence and investigate. Never extract with a general purpose tar command. Leave the signed package untouched. Keep runtime settings outside it.

## 4. Backup and restore rehearsal

Confirm remaining capacity covers package, image import, old images, dumps, encryption, live storage growth and Docker overhead. Use separate encrypted backup storage mounted before creating the backup directory. Never prune old images for space. Ensure ongoing PostgreSQL WAL/PITR coverage and application media retention for disaster recovery. If absent, establish a separately authorized recovery plan before the window. Record UTC boundaries and a quiet window. Wait for active outbound queues, broadcasts, uploads and scheduled tasks to drain. Dumps and file copies span different instants. Reconcile media inventories against the restored database and repeat any inconsistent copy. Do not pause inbound processing or assume an atomic snapshot across services.

```bash
cd "$dir/package/deploy"
(cd "$dir" && python3 -I "$verifier" verify "$sha")
bash scripts/backup-release.sh "$sha" "$old"
(cd "$backup" && sha256sum --strict -c SHA256SUMS)
docker inspect -f '{{.Image}}' "$(cd "$old" && docker compose -p messenger -f docker-compose.yml ps -q postgres)" > "$backup/postgres.id"
docker image save -o "$backup/postgres.tar" "$(cat "$backup/postgres.id")"
tar -C "$backup" -cf - . | age -r VERIFIED_OFFSITE_AGE_PUBLIC_RECIPIENT -o "$backup.age"
sha256sum "$backup.age" | cut -d' ' -f1 > "$backup.age.sha256"
rclone copyto --immutable "$backup.age" "backup-vault:seysend/$sha/production.tar.age"
rclone cat "backup-vault:seysend/$sha/production.tar.age" | sha256sum | cut -d' ' -f1 | cmp - "$backup.age.sha256"
```

The backup includes a custom PostgreSQL dump and globals, Redis RDB, local media, deployment env files, Compose, Caddyfile, web, downloads, exact previous images and rollback overrides. Keep existing Caddy certificate volumes in place. Inventory and separately encrypt any additional host-level configuration, secrets, certificates, cron jobs and override files outside these paths. Stop on an unexpected project layout or drift between files and running settings. Use immutable offsite retention and test key recovery. Never store the age private key on production.

For Spaces or retained S3 media use a preconfigured source with read/list rights only on the confirmed bucket. Use an independent encrypted rclone crypt destination with immutable retention and a new prefix. Include any other active media buckets. Record bucket policies, versioning, lifecycle, CORS, CDN settings and object metadata privately. This copies current objects. Retain version histories separately where used. Never sync back.

```bash
src=spaces-readonly:CONFIRMED_MEDIA_BUCKET
dst=encrypted-offsite:seysend/$sha/spaces
rclone copy "$src" "$dst" --immutable --metadata --transfers 2
rclone check "$src" "$dst" --download --checkers 2
```

On a trusted disposable rehearsal host retrieve the encrypted archive and verify its digest against the independently recorded hash. Retrieve the signed package and verify it as in section 3. If applicable use `rclone copy "encrypted-offsite:seysend/$sha/spaces" ./restored-spaces --immutable` and `rclone check "encrypted-offsite:seysend/$sha/spaces" ./restored-spaces --download` in a private fresh directory. Place production.tar.age inside the private staging directory $dir with the verified package. Compare sha256sum production.tar.age with the independently recorded digest before decrypting. Disconnect external connectivity. No production database, Redis, bucket, SMTP or Meta access. Never start the application or worker against this copy. Use encrypted disk sized for the full database. Restore under a fresh PostgreSQL role matching the owner. Do not apply production globals to another system.

```bash
set -euo pipefail
umask 077
cd "$dir"
mkdir restore restored-config restored-media
age -d -i /secure/offsite-age-key production.tar.age | tar -xf - -C restore
(cd restore && sha256sum -c SHA256SUMS)
tar -xf restore/media.tar -C restored-media
tar -xf restore/config.tar -C restored-config
tar -C restored-media -df "$PWD/restore/media.tar"
test -s restored-config/backend.env && test -s restored-config/web/index.html
(cd "$dir" && python3 -I /etc/seysend/release_integrity.py verify "$sha")
docker image load -i restore/postgres.tar
docker image load -i restore/images.tar
docker image load -i package/backend.tar
test "$(docker image inspect -f '{{.Id}}' "messenger-prod-backend:$sha")" = "$(cat package/IMAGE_ID)"
lab=seysend-rehearsal-${sha:0:12}
docker run -d --name "$lab" --network none -e POSTGRES_USER=messenger -e POSTGRES_DB=messenger \
  -e POSTGRES_HOST_AUTH_METHOD=trust "$(cat restore/postgres.id)"
for i in {1..60}; do docker exec "$lab" pg_isready -h 127.0.0.1 -U messenger && break; sleep 1; done
docker exec -i "$lab" pg_restore -U messenger -d messenger --exit-on-error < restore/db.dump
counts() {
  docker exec "$lab" psql -XAt -v ON_ERROR_STOP=1 -U messenger -d messenger -c \
    'SELECT (SELECT count(*) FROM "Message"),(SELECT count(*) FROM "Broadcast"),(SELECT count(*) FROM "Contact"),(SELECT count(*) FROM "User"),(SELECT count(*) FROM "Group");'
}
counts > before
for action in deploy status; do
  docker run --rm --network "container:$lab" -e DATABASE_URL=postgresql://messenger@127.0.0.1:5432/messenger \
    "$(cat package/IMAGE_ID)" node node_modules/prisma/build/index.js migrate "$action"
done
counts | cmp - before
docker stop "$lab"
```

Verify historical status distributions, sample attachments against the restored private media, rollback image IDs and previous web build. Rehearse rollout and application rollback separately with synthetic records and isolated Redis. Record results and securely retire only the disposable host per retention policy. Repeat backup if stale. A failed rehearsal blocks installation.

## 5. Initial installation with all switches disabled

Confirm signed authorization, current backup, successful restore, adequate headroom, trusted Docker context and maintenance window. Check database health, no migration in progress, prior configuration and asset paths. No production UAT stack may share this project. Keep the old directory intact. Coordinate with backup jobs and operators so the old Compose file is never used to recreate the new stack accidentally. The commands assume the running deploy directory matches `old`. Use an environment without shell overrides for Compose, domain, storage or data settings.

```bash
(cd "$dir" && python3 -I "$verifier" verify "$sha")
cd "$dir/package/deploy"
runtime="$dir/runtime"
mkdir -m700 "$runtime"
install -m600 "$old/.env" "$runtime/.env"
install -m600 "$old/backend.env" "$runtime/backend.env"
export SEYSEND_RELEASE="$sha"
stack() { docker compose --env-file "$runtime/.env" -p seysend -f docker-compose.yml "$@"; }
flags() {
  python3 - "$@" <<'PY'
import pathlib,sys,re,os,tempfile
path=pathlib.Path("../../runtime/backend.env")
keys=["TEMPLATE_"+x+"_ENABLED" for x in ("MANAGEMENT","SUBMISSION","STATUS_SYNC","STATUS_WEBHOOK")]
values=sys.argv[1:5]
pilot=sys.argv[5:]
if values[1:2]==["true"]:
    if len(pilot)!=1 or not re.fullmatch(r"[0-9]+:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+:[1-9][0-9]*",pilot[0]): sys.exit("Missing approved pilot")
elif pilot: sys.exit("Unexpected pilot")
if len(values)!=4 or set(values)-{"true","false"} or path.is_symlink(): sys.exit("Invalid flag change")
lines=path.read_bytes().splitlines(keepends=True)
with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
    for line in lines:
        if line.startswith(b"TEMPLATE_PILOT="): continue
        if line.split(b"=",1)[0] in [k.encode() for k in keys]: continue
        if re.match(rb"\s*(export\s+)?TEMPLATE_.*_ENABLED\s*=",line): sys.exit("Review flag syntax")
        f.write(line if line.endswith(b"\n") else line+b"\n")
    for k,v in zip(keys,values): f.write((k+"="+v+"\n").encode())
    if pilot: f.write(("TEMPLATE_PILOT="+pilot[0]+"\n").encode())
os.replace(f.name,path)
PY
}
flags false false false false
stack config --quiet
(cd "$dir" && python3 -I "$verifier" verify "$sha")
bash scripts/deploy.sh "$sha"
```

Only type `deploy FULL_SHA` when authorized. The script validates backup checksums, existing project, volumes and running rollback images, disabled effective API/worker settings, Caddy syntax and the five completed historical migration names and checksums. CRLF/checksum differences require investigation. It loads the signed backend image under a new tag, checks its ID and OCI revision and runs Prisma migrate deploy and status. Only the three reviewed additive migrations are expected. No reset, seed, db push, volume recreation, database/Redis restart or dedicated worker startup. A partial migration or a mismatched image stops the process. Inspect migration history before any recovery. Never rerun blindly. The prior API is compatible with the additive schema in the lab. Expect brief connection interruption while services change.

In each new root shell set the approved sha, dir=/opt/seysend/releases/$sha, runtime=$dir/runtime and verifier=/etc/seysend/release_integrity.py. Change to "$dir/package/deploy" and redefine stack and flags as above without running the installation commands. Use the exact versioned directory and `export MESSENGER_RELEASE="$(cat ../RELEASE)"` for all future stack commands. Update authorized operator paths and backup schedules after acceptance. Retain the previous downloads path until a separately planned move. Never run a generic compose up from either directory.

## 6. Confirm existing operations first

Run on the VPS from the versioned deploy directory. Define `stack` as above in each fresh shell. Compare counts and health with the pre-change baseline and normal concurrent activity. Repeat after a representative busy period. Look at sanitized metrics and structured counts rather than dumping raw logs.

```bash
origin=https://VERIFIED_PRODUCTION_DOMAIN
stack ps
stack --profile templates ps -a template-worker
test -z "$(stack --profile templates ps -aq template-worker)"
curl -fsS "$origin/api/health" | python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("ok") is not True)'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$origin/api/template-management")" = 404
curl -fsS -o /dev/null "$origin/"
curl -fsS -o /dev/null "$origin/downloads/version.json"
for s in api worker; do
  id=$(stack ps -q "$s")
  test "$(docker inspect -f '{{.Image}}' "$id")" = "$(cat ../IMAGE_ID)"
  docker inspect -f '{{.State.Status}} restarts={{.RestartCount}}' "$id"
done
stack exec -T postgres psql -X -v ON_ERROR_STOP=1 -U messenger -d messenger -c \
  'SELECT migration_name,finished_at IS NOT NULL AS complete FROM _prisma_migrations ORDER BY 1; SELECT status,count(*) FROM "Message" GROUP BY status; SELECT count(*) FROM "TemplateSubmission";'
stack exec -T redis sh -ec 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping'
docker stats --no-stream $(stack ps -q)
df -h /
```

Require healthy API, PostgreSQL and Redis, stable messaging worker, no dedicated worker, eight completed migrations, zero new submissions and no management navigation. Verify TLS, prior web and installed client login/refresh/logout, Owner/Admin/Staff access and denials, assigned lines, inbox history and sockets, contacts, groups, folders, exports, media retrieval, previous attachments, approved picker and every historical locale. Check normal authorized inbound, text, media, template, broadcast audience, opt-out, personalization, delivery/read updates and worker queue drain against pre-install observations. Use passive observation or separately approved test recipients, never trigger a real send simply to smoke-test. Record anything unobserved as pending. Stop on regressions, drift, sustained queue growth, missing data, repeated restarts, latency or OOM pressure. Require operator sign-off before proposing activation.

## 7. Separate Owner activation and pilot

Only after section 6, read-only compatibility evidence, independent authorization and a fresh backup. Validate all active Owners and zero Admin grants. Keep grants empty, check again during the pilot. This uses existing roles. All active Owners have access and can grant access. If a single named Owner must be isolated among multiple Owners, hold activation. No automatic activation. Enabling management can read the live catalog.

```bash
gate() {
  test "$(stack exec -T postgres psql -XAt -v ON_ERROR_STOP=1 -U messenger -d messenger -c \
    "SELECT (SELECT count(*) FROM \"TemplatePermission\")+(SELECT count(*) FROM \"TemplateSubmission\" WHERE state IN ('QUEUED','POSTING','SUBMISSION_UNKNOWN'))")" = 0
}
refresh_api() {
  stack up -d --no-deps --no-build --pull never --wait --force-recreate api
  stack exec -T caddy caddy reload --config /etc/caddy/Caddyfile
}
refresh_templates() {
  stack --profile templates up -d --no-deps --no-build --pull never --wait --force-recreate template-worker
  stack --profile templates ps template-worker
}
gate
flags true false false false
refresh_api
```

Verify Owner list, preview and a synthetic local draft only, denied Admin/Staff requests, unchanged picker and no submit action. After separate approval for live reads, confirm clock sync, Redis script access and capacity. Enable scheduled reconciliation separately.

```bash
gate
flags true false true false
refresh_templates
refresh_api
```

The dedicated profile runs `node dist/src/startTemplateWorker.js` under tini with internal data access and outbound egress, no published ports or media mount, read-only root and 16 MiB temporary storage. The limit is 0.5 CPU, 384 MiB and 80 PIDs pending load testing. Health checks every 15 seconds require a live PID and heartbeat under 45 seconds, after a 30-second startup allowance. Three failures flag unhealthy. Alert on this condition, missed polls, failed reads, throttling, memory pressure, slow queries and messaging latency. Restart unless stopped covers exits. Health failures alone need operator action. Shutdown has 115 seconds inside a 125-second grace period. Disabled workers stay idle. Verify status parity after a scheduled cycle. Keep webhook hints off pending separate signed-event validation.

**One production submission requires both the operator's and the customer's written authorization.** First complete separately authorized non-production creation/readback for the exact category, locale, supported components and 43200-second TTL. Keep Sinhala draft-only. Record the target WABA, designated Owner, cost and reclassification risk, one unique name, reviewed revision, exact content and synthetic samples, time window, cancellation conditions and evidence owner. No customer data in samples. Approval to create grants no send permission. Verify zero grants and no outstanding attempts. Keep other Owners out of the window. The server and worker limit production submission to the configured WABA, active Owner, draft ID and revision under Graph v26.0. Keep the window supervised. If exclusive operation cannot be ensured, do not enable.

```bash
# Use one new synthetic draft only. Choose a distinctive unused name.
# Example body is "Hello {{1}}, your appointment is on {{2}}." with Sample and Monday.
# Inspect only identifiers on the private terminal. Confirm the reviewed revision in the UI.
stack exec -T postgres psql -X -v ON_ERROR_STOP=1 -U messenger -d messenger -c \
  'SELECT id FROM "User" WHERE role=$$OWNER$$ AND "isActive"; SELECT "wabaId",id,revision FROM "ManagedTemplate" WHERE workflow=$$DRAFT$$ AND "discardedAt" IS NULL AND name=$$REVIEWED_SYNTHETIC_NAME$$;'
pilot=NUMERIC_WABA:OWNER_ID:DRAFT_ID:REVISION
gate
flags true true true false "$pilot"
refresh_templates
refresh_api
```

Confirm the API and worker are healthy. Have the authorized Owner confirm the single reviewed draft once. Monitor the audit and attempt status to a definitive result or uncertainty. Stop immediately on anomalies. Close the window even on failure. Record the displayed GRAPH_HTTPSTATUS_CODE, state and UTC time privately. Never paste Graph bodies into logs. On rejection, unknown result, changed category or absent or mismatched TTL, leave submission disabled. Review the sanitized error and the official account console privately. Do not retry with another locale, omitted field, changed category or shorter TTL. Never send, edit or delete an existing template during this pilot. A timeout, interrupted POST or unknown status must be investigated against the exact WABA without a repeat POST. Do not release delayed queued work on a subsequent activation. Confirm actual locale, content, readback TTL, requested and effective categories and status with the customer. An observed TTL is still distinct from measured delivery expiry. A send test needs separate written permission, a designated consenting test number and a separate runbook. No broadcast pilot.

```bash
flags true false true false
refresh_api
stack --profile templates stop -t 125 template-worker
stack exec -T postgres psql -X -U messenger -d messenger -c 'SELECT state,count(*) FROM "TemplateSubmission" GROUP BY state;'
```

Only after a confirmed creation, with read permission, substitute the numeric ID from the attempt. For a failure or unknown result stop here and investigate.

```bash
docker exec -i -e NODE_DEBUG= -e NODE_OPTIONS= "$(stack ps -q api)" node --input-type=commonjs - --read-only CONFIRMED_NUMERIC_PILOT_ID < scripts/meta-readonly.cjs
# Only after reviewing all attempts and retaining approval for status polling
gate
refresh_templates
```

## 8. Disable and roll back without overwriting new activity

For an activated feature, stop accepting submissions, drain any claimed attempt and record all queued, posting and unknown states. Do not restart a submission-enabled worker until individually reconciled. From the current versioned deploy directory with the functions above run the following. Skip the feature shutdown block if initial installation was already disabled.

```bash
flags false false false false
refresh_api
stack --profile templates stop -t 125 template-worker
stack exec -T postgres psql -X -U messenger -d messenger -c 'SELECT state,count(*) FROM "TemplateSubmission" GROUP BY state;'
```

If application rollback is needed, verify the retained old deploy directory and previous web assets. Confirm the backup is intact and no changes to settings or storage have been made since installation. For a changed configuration reconcile it explicitly with the operator first. Use the release's reviewed script for the initial disabled rollout or after feature shutdown.

```bash
cd "/opt/seysend/releases/$sha/package/deploy"
(cd "$dir" && python3 -I "$verifier" verify "$sha")
bash scripts/rollback.sh "$sha"
curl -fsS "$origin/api/health"
cd "$(cat "/var/backups/seysend/$sha/previous")"
docker compose -p messenger -f docker-compose.yml -f "/var/backups/seysend/$sha/rollback.yaml" ps
```

Type `rollback FULL_SHA` only after reviewing impact, including reintroduction of legacy sensitive logging. Restrict access and prioritize a sanitized forward fix. Repeat section 6 using previous image IDs and expected legacy behavior. Keep using the rollback override with the previous deployment. If tags are missing, verify the backup and load `images.tar` only after checking for tag conflicts. Keep the latest PostgreSQL, WAL, Redis queues, media, Spaces objects, attempts, audit history and all additive tables. Never restore the old dump over live activity, reset volumes, replay queues or delete remote templates. For actual corruption isolate writes under incident control, preserve the latest state, restore PITR and backups to a separate host and reconcile post-backup writes and delivery identifiers before any approved cutover. A dump alone cannot recover those writes.

## Release approval governance options

`deploy/scripts/review-release.mjs` and `deploy/scripts/prepare-release.sh` support both policies explicitly (recorded inside `package/BUILD` — never fabricating GitHub approval metadata):

- **Option B — Founder-Operated Manual Approval Policy (Approved for Routine Founder Releases: `APPROVAL_POLICY=founder` / `-ApprovalPolicy Founder`):**
  - Requires a clean `refs/heads/main` commit matching `$sha`, a founder attestation JSON (`release.ps1 -Action Attest`) with `policy: "founder_manual"`, `independent_pr_review: false`, explicit risk acceptance `"I accept solo-operator release risk for SeySend commit <sha>"`, recorded test evidence, offline GPG detached signature (`approval.txt` + `approval.txt.sig`) verified by `/etc/seysend/release_integrity.py`, encrypted DB + Spaces backup + isolated restore rehearsal, and interactive deployment confirmation.
- **Option A — Independent Collaborator Review & Signing Policy (Stricter Policy Retained: `APPROVAL_POLICY=independent` / `-ApprovalPolicy Independent`):**
  - Requires a merged PR to `main` approved by a distinct GitHub collaborator (`RELEASE_REVIEWER`) on the final PR head before merge, plus the same offline GPG detached signature and archive integrity checks.

## Synthetic UAT only

Use only `deploy/uat/compose.yaml` in its own directory with project `seysend-uat` and a fresh UAT-only environment file. Do not use the legacy branch deploy path. Set `UAT_RELEASE` to a unique reviewed tag, `UAT_DB_PASSWORD` to a new hex secret and `UAT_ACCESS`, `UAT_MEDIA`, `UAT_VERIFY` to independent random secrets of at least 48 characters. Build web with dotenv disabled, no EXPO_PUBLIC_API_URL, and check the bundle targets same origin. Supply it only under `deploy/uat/web`. Use synthetic users and data. The proxy binds loopback port 18081, routes `/api/*` including sockets to the UAT API, and uses separate networks, data, cache and media volumes. No production env file, email, Spaces or live Meta credentials. Preview uses a reserved invalid destination until an isolated HTTPS endpoint is authorized. Check the actual APK URL and update channel before distribution. UAT was only rendered with synthetic inputs in this review.
