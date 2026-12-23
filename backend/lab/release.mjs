import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { verifyReview } from "../../.github/scripts/review.mjs";
import { verifyFounderAttestation } from "../../deploy/scripts/review-release.mjs";
import readOnly from "../../deploy/scripts/meta-readonly.cjs";
import { probe, version, verifyResponseVersion } from "../meta-test/probe.mjs";
const { parse } = createRequire(new URL("../../app/package.json", import.meta.url))("yaml");
const file = (path) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const yaml = (path) => parse(file(path), { merge: true });
const workflow = yaml(".github/workflows/release-review.yml");
assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
assert(!/secrets\.|ssh |rsync |docker compose/.test(JSON.stringify(workflow)));
assert.match(workflow.jobs.package.if, /refs\/heads\/main/);
assert(workflow.jobs.package.steps.some((s) => s.run === "node .github/scripts/check-release.mjs"));
const args = {
  event: "workflow_dispatch",
  repo: "test/repo",
  ref: "refs/heads/main",
  sha: "a".repeat(40),
  approved: "a".repeat(40),
  reviewer: "reviewer",
};
const pr = {
  number: 1,
  base: { ref: "main", repo: { full_name: args.repo } },
  merged_at: "2026-10-03",
  merge_commit_sha: args.sha,
  user: { id: 2 },
  head: { sha: "b".repeat(40) },
};
const review = {
  user: { type: "User", login: "reviewer", id: 3 },
  author_association: "COLLABORATOR",
  state: "APPROVED",
  id: 5,
  submitted_at: "2026-10-01",
  commit_id: pr.head.sha,
};
const verify = (change = {}, reviews = [review], pulls = [pr], sha = args.sha) =>
  verifyReview({ ...args, ...change }, async (path) =>
    path === "commits/main" ? { sha } : path.startsWith("commits/") ? pulls : reviews,
  );
await verify();
await verify({ event: "local_release" });
await assert.rejects(verify({ event: "local_release", ref: "refs/heads/feature/template-management" }));
for (const change of [
  { event: "push" },
  { ref: "refs/heads/feature/foo" },
  { approved: "bad" },
  { reviewer: "other" },
])
  await assert.rejects(verify(change));
for (const reviews of [
  [],
  [{ ...review, user: { ...review.user, id: 2 } }],
  [{ ...review, commit_id: "old" }],
  [{ ...review, submitted_at: "2026-10-04" }],
  [review, { ...review, id: 6, state: "DISMISSED" }],
  [review, { ...review, id: 7, state: "CHANGES_REQUESTED" }],
])
  await assert.rejects(verify({}, reviews));
await assert.rejects(verify({}, [review], []));
await assert.rejects(verify({}, [review], [pr], "new"));
console.log(
  "PASS manual release, reviewed current main, stale/dismissed/self approvals and direct pushes denied",
);

const prod = yaml("deploy/docker-compose.yml"),
  uat = yaml("deploy/uat/compose.yaml");
// Parse fully interpolated synthetic plans from stdin only. No daemon or real env files.
function render(source) {
  const env = {
    COMPOSE_DISABLE_ENV_FILE: "1",
    POSTGRES_PASSWORD: "synthetic",
    REDIS_PASSWORD: "synthetic",
    UAT_RELEASE: "test",
    UAT_DB_PASSWORD: "test",
    UAT_ACCESS: "a".repeat(48),
    UAT_MEDIA: "b".repeat(48),
    UAT_VERIFY: "synthetic",
    SEYSEND_RELEASE: "a".repeat(40),
    DOMAIN: "synthetic.invalid",
    ACME_EMAIL: "test@synthetic.invalid",
  };
  for (const key of ["PATH", "SystemRoot", "USERPROFILE", "TEMP", "TMP", "HOME"])
    if (process.env[key]) env[key] = process.env[key];
  return JSON.parse(
    execFileSync(
      "docker",
      ["compose", "-f", "-", "--profile", "templates", "config", "--no-env-resolution", "--format", "json"],
      { input: file(source).replace("env_file: ../../runtime/backend.env", "env_file: []"), env, encoding: "utf8" },
    ),
  );
}
const production = render("deploy/docker-compose.yml"),
  staging = render("deploy/uat/compose.yaml");
assert.equal(production.name, "seysend");
assert.equal(staging.name, "seysend-uat");
assert.equal(production.services["template-worker"].volumes?.length ?? 0, 0);
const caddyMounts = production.services.caddy.volumes;
assert(
  caddyMounts.some(
    (v) =>
      v.source === "/opt/seysend/prod/deploy/downloads" &&
      v.target === "/srv/downloads" &&
      v.read_only === true,
  ),
  "Caddy must preserve production downloads mount /opt/seysend/prod/deploy/downloads:/srv/downloads:ro",
);
for (const scope of ["networks", "volumes"]) {
  const used = new Set(Object.values(production[scope]).map((v) => v.name));
  assert(Object.values(staging[scope]).every((v) => v.name.startsWith("seysend-uat_") && !used.has(v.name)));
}
assert.equal(render("backend/meta-test/compose.yaml").name, "seysend-meta-test");
const worker = prod.services["template-worker"];
assert.equal(worker.image, prod.services.api.image);
assert.deepEqual(worker.command, ["node", "dist/src/startTemplateWorker.js"]);
assert(existsSync(new URL("../" + worker.command[1], import.meta.url)));
assert.equal(
  "node " + worker.command[1],
  JSON.parse(file("backend/package.json")).scripts["start:templates"],
);
assert.deepEqual(worker.networks, ["internal", "egress"]);
assert(prod.networks.internal.internal && !prod.networks.egress?.internal);
assert(worker.cpus && worker.mem_limit && worker.pids_limit && worker.restart === "unless-stopped");
assert(worker.healthcheck.test.join(" ").includes("template-worker.heartbeat"));
assert.deepEqual(worker.profiles, ["templates"]);
assert(!worker.volumes.length && worker.read_only && !worker.ports);
assert.equal(uat.name, "seysend-uat");
assert.notEqual(uat.name, prod.name);
assert.deepEqual(uat.services.proxy.ports, ["127.0.0.1:18081:8080"]);
assert(uat.networks.sandbox.internal);
assert(!Object.keys(uat.volumes).some((key) => key in prod.volumes));
for (const s of Object.values(uat.services)) assert(!s.env_file && !s.container_name);
for (const key of ["api", "worker"]) {
  const s = uat.services[key];
  assert.match(s.image, /^seysend-uat-backend:/);
  assert.deepEqual(s.networks, ["sandbox"]);
  assert.equal(s.environment.STORAGE_DRIVER, "local");
  assert.equal(s.environment.WA_DRY_RUN, "true");
  assert.match(s.environment.DATABASE_URL, /@db:5432\/seysend_uat$/);
  assert.equal(s.environment.REDIS_URL, "redis://cache:6379");
  assert.equal(s.environment.PUBLIC_API_URL, "http://127.0.0.1:18081");
}
const builds = JSON.parse(file("app/eas.json")).build;
assert.equal(builds.preview.env.EXPO_PUBLIC_API_URL, "https://seysend-uat.invalid");
assert.notEqual(builds.production.env.EXPO_PUBLIC_API_URL, builds.preview.env.EXPO_PUBLIC_API_URL);
console.log("PASS compiled worker command, service limits, separate UAT assets, Android preview destination");

const real = yaml("backend/meta-test/compose.yaml");
verifyResponseVersion(new Response("", { headers: { "Facebook-API-Version": version } }));
assert.throws(() => verifyResponseVersion(new Response("")));
assert.throws(() =>
  verifyResponseVersion(new Response("", { headers: { "facebook-api-version": "v99.0" } })),
);
assert.equal(JSON.parse(file("backend/meta-test/account.example.json")).enabled, false);
const approvalDefaults = JSON.parse(file("backend/meta-test/approval.example.json"));
assert.equal(approvalDefaults.allowSubmission, false);
assert.equal(approvalDefaults.allowMessage, false);
assert.deepEqual(approvalDefaults.testRecipients, []);
assert.deepEqual(Object.keys(real.services), ["probe"]);
assert(
  !/DATABASE_URL|REDIS_URL|S3_|WA_ACCESS_TOKEN|external:|env_file|docker.sock/.test(
    file("backend/meta-test/compose.yaml"),
  ),
);
assert(file("backend/src/config.ts").includes('WA_GRAPH_VERSION: z.string().default("' + version + '")'));
for (const f of ["backend/.env.example", "deploy/backend.env.example"])
  assert(file(f).includes("WA_GRAPH_VERSION=" + version));
const a = {
  enabled: true,
  version,
  waba: "111111",
  phoneId: "222222",
  run: "mock12345",
  category: "UTILITY",
  language: "en",
  recipient: "15550100000",
};
const b = {
  nonProductionOnly: true,
  allowedWaba: a.waba,
  allowedPhoneId: a.phoneId,
  allowSubmission: true,
  allowMessage: true,
  testRecipients: [a.recipient],
};
const attempts = new Set(),
  calls = [];
let remote;
const io = {
  confirm: async () => true,
  reserve: (k) => {
    assert(!attempts.has(k));
    attempts.add(k);
  },
  request: async (path, body) => {
    calls.push({ path, body });
    if (path.startsWith(a.waba + "?")) return { id: a.waba, phone_numbers: { data: [{ id: a.phoneId }] } };
    if (path.endsWith("/messages")) return { messages: [{ id: "mock" }] };
    if (body) return (remote = { ...body, id: "333333", status: "PENDING" });
    if (path.startsWith("333333?")) return remote;
    return { data: remote ? [remote] : [] };
  },
};
for (const change of [
  { enabled: false },
  { version: "v99" },
  { waba: "999999" },
  { phoneId: "777777" },
  { language: "en_US" },
])
  await assert.rejects(probe({ ...a, ...change }, b, "check", io));
await assert.rejects(probe(a, { ...b, nonProductionOnly: false }, "check", io));
await assert.rejects(probe(a, { ...b, allowSubmission: false }, "submit", io));
await assert.rejects(probe(a, { ...b, allowMessage: false }, "send", io));
await assert.rejects(probe(a, { ...b, testRecipients: [] }, "send", io));
assert.equal(calls.length, 0);
await assert.rejects(
  probe(a, b, "check", { ...io, request: async () => ({ id: a.waba, phone_numbers: { data: [] } }) }),
);
await assert.rejects(probe(a, b, "submit", { ...io, confirm: async () => false }));
assert.equal(attempts.size, 0);
await probe(a, b, "submit", io);
const saved = remote;
assert.equal(saved.message_send_ttl_seconds, 43200);
assert.deepEqual(
  saved.components.map((c) => c.type),
  ["HEADER", "BODY", "FOOTER"],
);
remote = { ...saved, message_send_ttl_seconds: 3600 };
await assert.rejects(probe(a, b, "read", io));
remote = undefined;
await assert.rejects(probe(a, b, "submit", io));
remote = saved;
await assert.rejects(probe(a, b, "send", io));
remote.status = "APPROVED";
await probe(a, b, "read", io);
await probe(a, b, "send", io);
await assert.rejects(probe(a, b, "send", io));
assert.equal(calls.filter((c) => c.body).length, 2);
assert.equal(calls.find((c) => c.body?.to).body.to, a.recipient);
// A lost response leaves the marker consumed even if the next GET looks empty.
remote = undefined;
let transmitted = 0;
const lost = {
  ...io,
  request: async (path, body) => {
    if (!body) return io.request(path);
    transmitted++;
    throw Error("mock timeout");
  },
};
for (let n = 0; n < 2; n++) await assert.rejects(probe({ ...a, run: "lost12345" }, b, "submit", lost));
assert.equal(transmitted, 1);
const trace = [];
const env = { WA_BUSINESS_ACCOUNT_ID: "12345", WA_ACCESS_TOKEN: "synthetic-secret", WA_PHONE_NUMBER_ID: "881122" };
const output = (...values) => trace.push(values.join(" "));
const get = async (url, options) => {
  assert.equal(url.origin, "https://graph.facebook.com");
  assert.equal(options.method, "GET");
  assert.equal(options.redirect, "error");
  assert.equal(options.headers.Authorization, "Bearer " + env.WA_ACCESS_TOKEN);
  assert(!url.href.includes(env.WA_ACCESS_TOKEN));
  const data = {
    "/v26.0/12345": { id: "12345" },
    "/v26.0/12345/phone_numbers": { data: [{ id: env.WA_PHONE_NUMBER_ID }] },
    "/v26.0/me/permissions": {
      data: ["management", "messaging"].map((k) => ({
        permission: "whatsapp_business_" + k,
        status: "granted",
      })),
    },
    "/v26.0/12345/message_templates": { data: [saved] },
    "/v26.0/333333": saved,
  }[url.pathname];
  assert(data);
  return Response.json(data, { headers: { "facebook-api-version": version } });
};
assert.equal(await readOnly.inspectMeta(env, get, output), 0);
await assert.rejects(readOnly.inspectMeta({ ...env, WA_PHONE_NUMBER_ID: "777" }, get, output));
assert.equal(await readOnly.inspectMeta(env, get, output, saved.id), 0);
await assert.rejects(readOnly.inspectMeta(env, get, output, "88888"));
await assert.rejects(readOnly.inspectMeta(env, get, output, "../messages"));
assert.equal(
  await readOnly.inspectMeta(
    env,
    (url, options) =>
      url.pathname.endsWith("/" + saved.id)
        ? Response.json(
            { ...saved, message_send_ttl_seconds: 3600 },
            { headers: { "facebook-api-version": version } },
          )
        : get(url, options),
    output,
    saved.id,
  ),
  2,
);
await assert.rejects(readOnly.inspectMeta(env, async () => Response.json({ id: "12345" }), output));
await assert.rejects(readOnly.inspectMeta({ ...env, WA_GRAPH_VERSION: "v23.0" }, get, output));
await assert.rejects(readOnly.inspectMeta({ ...env, WA_GRAPH_VERSION: "v24.0" }, get, output));
await assert.rejects(
  readOnly.inspectMeta(
    env,
    async () => Response.json({ id: "99999" }, { headers: { "facebook-api-version": version } }),
    output,
  ),
);
assert.equal(
  await readOnly.inspectMeta(
    env,
    async (u, o) =>
      u.pathname.includes("permissions")
        ? Response.json(
            { error: { code: 100, message: env.WA_ACCESS_TOKEN } },
            { status: 400, headers: { "facebook-api-version": version } },
          )
        : get(u, o),
    output,
  ),
  2,
);
for (const value of [saved.name, env.WA_ACCESS_TOKEN, env.WA_BUSINESS_ACCOUNT_ID])
  assert(!trace.join(" ").includes(value));
const prepare = file("deploy/scripts/prepare-release.sh"),
  install = file("deploy/scripts/deploy.sh"),
  rollback = file("deploy/scripts/rollback.sh"),
  backup = file("deploy/scripts/backup.sh"),
  psRelease = file("deploy/scripts/release.ps1");
assert.match(prepare, /node deploy\/scripts\/review-release.mjs/);
assert.match(prepare, /git archive "\$sha"/);
assert.match(prepare, /SOURCE_DATE_EPOCH/);
assert(!prod.services.api.build);
assert.match(install, /\/opt\/seysend\/prod\/deploy/);
assert.match(install, /\/opt\/seysend\/releases\/\[0-9a-f\]\{40\}\/package\/deploy/);
assert.match(install, /\/opt\/seysend\/prod\/deploy\/downloads/);
assert.match(install, /validate_runtime_env\.py --env/);
assert.match(install, /validate_runtime_env\.py --migrations/);
assert.match(backup, /DEPLOY_DIR="\$\{DEPLOY_DIR:-\/opt\/seysend\/prod\/deploy\}"/);
assert.match(psRelease, /StrictHostKeyChecking=yes/);
assert.match(psRelease, /\/opt\/seysend\/prod\/deploy/);
assert.match(psRelease, /\$HOME\/\$remoteDir/);
assert.match(install, /Expected all template switches off/);
assert.match(install, /Expected effective WA_GRAPH_VERSION=v26\.0/);
assert.match(install, /IMAGE_ID/);
assert(
  install.indexOf("release_integrity.py verify") > 0 &&
    install.indexOf("release_integrity.py verify") < install.indexOf("docker image load"),
);
assert.match(prepare, /python3 -I "\$verifier" build/);
assert.match(install, /org.opencontainers.image.revision/);
assert.match(install, /migrate deploy/);
assert.match(rollback, /seysend-rollback-/);
assert.match(rollback, /previous_env/);
assert(!/pg_restore|migrate|\bdown\b|prune|stack build/.test(rollback));

// Option B Founder Attestation validation tests (strictly rejects fabricated independent review)
const validAttestation = {
  policy: "founder_manual",
  independent_pr_review: false,
  commit_sha: args.sha,
  operator: "founder",
  risk_acceptance: "I accept solo-operator release risk for SeySend commit " + args.sha,
  tests_verified: true,
  test_evidence: ["backend/lab/release.mjs"],
  backup_and_restore_planned: true,
  created_at: "2026-12-23T00:00:00Z",
};
verifyFounderAttestation(validAttestation, args.sha);
for (const bad of [
  { policy: "independent" },
  { independent_pr_review: true },
  { commit_sha: "b".repeat(40) },
  { operator: "" },
  { risk_acceptance: "approved" },
  { tests_verified: false },
  { test_evidence: [] },
  { backup_and_restore_planned: false },
  { created_at: "not-a-date" },
]) {
  assert.throws(() => verifyFounderAttestation({ ...validAttestation, ...bad }, args.sha));
}

// Strict runtime backend.env transition & repeatable migration prefix tests
const validatorPath = fileURLToPath(new URL("../../deploy/scripts/validate_runtime_env.py", import.meta.url));
const pyBin = process.platform === "win32" ? "python" : "python3";
const tmp = mkdtempSync(join(tmpdir(), "seysend-env-test-"));
try {
  const runVal = (valArgs, input) =>
    spawnSync(pyBin, ["-I", validatorPath, ...valArgs], {
      input,
      encoding: "utf8",
    });
  const baseEnv = [
    "NODE_ENV=production",
    "STORAGE_DRIVER=s3",
    "S3_BUCKET=spaces-media",
    "WA_ACCESS_TOKEN=synthetic",
    "WA_BUSINESS_ACCOUNT_ID=12345",
  ].join("\n");
  const flagsOff = [
    "TEMPLATE_MANAGEMENT_ENABLED=false",
    "TEMPLATE_SUBMISSION_ENABLED=false",
    "TEMPLATE_STATUS_SYNC_ENABLED=false",
    "TEMPLATE_STATUS_WEBHOOK_ENABLED=false",
  ].join("\n");
  const checkEnv = (oldText, newText, ok) => {
    const f1 = join(tmp, "old.env");
    const f2 = join(tmp, "new.env");
    writeFileSync(f1, oldText + "\n");
    writeFileSync(f2, newText + "\n");
    const res = runVal(["--env", f1, f2]);
    assert.equal(res.status === 0, ok, `Expected ok=${ok} for env check; stderr=${res.stderr}`);
  };
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v23.0", baseEnv + "\nWA_GRAPH_VERSION=v26.0\n" + flagsOff, true);
  checkEnv(baseEnv, baseEnv + "\nWA_GRAPH_VERSION=v26.0\n" + flagsOff, true);
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v26.0\n" + flagsOff, baseEnv + "\nWA_GRAPH_VERSION=v26.0\n" + flagsOff, true);
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v23.0", baseEnv + "\nWA_GRAPH_VERSION=v23.0\n" + flagsOff, false);
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v23.0", baseEnv + "\n" + flagsOff, false);
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v23.0", baseEnv + "\nWA_GRAPH_VERSION=v26.0\nWA_GRAPH_VERSION=v26.0\n" + flagsOff, false);
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v23.0", baseEnv + "\nexport WA_GRAPH_VERSION=v26.0\n" + flagsOff, false);
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v23.0", baseEnv + "\nWA_GRAPH_VERSION=v26.0\nS3_BUCKET=evil\n" + flagsOff, false);
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v23.0", baseEnv + "\nWA_GRAPH_VERSION=v26.0\nUNAUTHORIZED=1\n" + flagsOff, false);
  checkEnv(baseEnv + "\nWA_GRAPH_VERSION=v23.0", baseEnv + "\nWA_GRAPH_VERSION=v26.0\nTEMPLATE_MANAGEMENT_ENABLED=true\nTEMPLATE_SUBMISSION_ENABLED=false\nTEMPLATE_STATUS_SYNC_ENABLED=false\nTEMPLATE_STATUS_WEBHOOK_ENABLED=false", false);

  const migDir = join(tmp, "migrations");
  const names = [
    "20261011064910_init",
    "20261025081200_contact_created_by",
    "20261025134206_wa_phone_line_access",
    "20261101163349_group_member_archived",
    "20261112100000_group_folders",
    "20261222090000_template_management",
    "20261222100000_template_sync_hint",
    "20261222110000_template_content",
  ];
  const hashes = names.map((n, i) => {
    const p = join(migDir, n);
    mkdirSync(p, { recursive: true });
    const sql = `-- migration ${i}\n`;
    writeFileSync(join(p, "migration.sql"), sql);
    return [n, createHash("sha256").update(sql).digest("hex")];
  });
  const rows = (list) => list.map(([n, h]) => `${n}|${h}|t`).join("\n") + "\n";
  assert.equal(runVal(["--migrations", migDir], rows(hashes.slice(0, 5))).status, 0);
  assert.equal(runVal(["--migrations", migDir], rows(hashes)).status, 0);
  mkdirSync(join(migDir, "20261225000000_future"), { recursive: true });
  writeFileSync(join(migDir, "20261225000000_future", "migration.sql"), "-- future\n");
  assert.equal(runVal(["--migrations", migDir], rows(hashes)).status, 0);
  assert.notEqual(runVal(["--migrations", migDir], `${hashes[0][0]}|deadbeef|t\n` + rows(hashes.slice(1, 5))).status, 0);
  assert.notEqual(runVal(["--migrations", migDir], `${hashes[0][0]}|${hashes[0][1]}|f\n` + rows(hashes.slice(1, 5))).status, 0);
  assert.notEqual(runVal(["--migrations", migDir], rows(hashes.slice(0, 4))).status, 0);
  assert.notEqual(runVal(["--migrations", migDir], rows([...hashes, ["20261225000000_future", "bad"], ["20261226000000_extra", "bad"]])).status, 0);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log("PASS Option B attestation, strict v26 runtime env transition, repeatable migration prefix, verified prod paths/downloads mount, release.ps1, release and rollback safeguards");
console.log(
  "PASS SIMULATED real-test guard checks, version, WABA/phone, consent, recipient, one-shot attempts. Zero network calls.",
);
