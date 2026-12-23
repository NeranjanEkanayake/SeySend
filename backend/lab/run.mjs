// No inherited application settings, production compose files or database locations.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { realpathSync, rmSync, lstatSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { mkdirSync, copyFileSync, cpSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { createServer } from "node:net";

const lab = fileURLToPath(new URL(".", import.meta.url));
const backend = resolve(lab, "..");
const mode = process.argv[2];
assert(["preflight", "generate", "baseline", "test", "demo", "ui", "interrupt-test"].includes(mode));
const random = () => randomBytes(32).toString("hex");
const project = "seysend-tm-68b0710-" + random().slice(0, 12);
const cwd = join(lab, "dist", project);
mkdirSync(join(lab, "dist"), { recursive: true });
assert.equal(realpathSync(join(lab, "dist")), join(realpathSync(lab), "dist"));
mkdirSync(cwd);
const identity = lstatSync(cwd, { bigint: true });
const empty = join(cwd, "empty.env");
writeFileSync(empty, "", { flag: "wx" });
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    /^(path|systemroot|windir|comspec|pathext|temp|tmp|home|userprofile|localappdata|appdata|programfiles|programdata)$/i.test(
      k,
    ),
  ),
);
const dockerEnv = {
  ...env,
  LAB_DB_PASSWORD: random(),
  COMPOSE_DISABLE_ENV_FILE: "1",
  DOCKER_HOST:
    process.platform === "win32"
      ? "npipe:////./pipe/dockerDesktopLinuxEngine"
      : "unix:///var/run/docker.sock",
};
const docker = (...args) =>
  execFileSync("docker", ["--host", dockerEnv.DOCKER_HOST, ...args], {
    cwd,
    env: dockerEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const compose = (...args) =>
  docker("compose", "--env-file", empty, "-p", project, "-f", join(lab, "compose.yaml"), ...args);
const port = async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const p = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return p;
};
function verify() {
  assert.equal(docker("info", "--format", "{{.OSType}}"), "linux");
  const plan = JSON.parse(compose("config", "--format", "json"));
  assert.equal(plan.name, project);
  assert.deepEqual(Object.keys(plan.services).sort(), ["cache", "db"]);
  assert.deepEqual(Object.keys(plan.networks), ["default"]);
  assert.equal(plan.networks.default.name, project + "_default");
  assert(!plan.networks.default.external);
  for (const [name, image, volume, target, port] of [
    ["db", "postgres:17-alpine", "data", "/var/lib/postgresql/data", 5432],
    ["cache", "redis:7-alpine", "cache", "/data", 6379],
  ]) {
    const s = plan.services[name];
    assert.equal(s.image, image);
    assert(!s.build && !s.privileged && !s.container_name && !s.network_mode && !s.env_file);
    assert.deepEqual(Object.keys(s.networks), ["default"]);
    assert.equal(s.volumes.length, 1);
    const v = s.volumes[0];
    assert(v.type === "volume" && v.source === volume && v.target === target);
    assert.equal(plan.volumes[volume].name, project + "_" + volume);
    assert(!plan.volumes[volume].external);
    assert.equal(s.ports.length, 1);
    assert(s.ports[0].host_ip === "127.0.0.1" && s.ports[0].target === port && !s.ports[0].published);
  }
  assert.equal(plan.services.db.environment.POSTGRES_DB, "seysend_synthetic");
  assert(plan.services.db.environment.POSTGRES_PASSWORD === dockerEnv.LAB_DB_PASSWORD);
  for (const cmd of [
    ["ps", "-aq"],
    ["volume", "ls", "-q"],
    ["network", "ls", "-q"],
  ]) {
    assert.equal(docker(...cmd, "--filter", "name=" + project), "");
  }
  console.log("Verified local Docker host, fresh project, volumes and loopback-only ports:", project);
}
function address(name, port) {
  const id = compose("ps", "-q", name);
  assert(/^[a-f0-9]{12,64}$/.test(id));
  const label = docker("inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}', id);
  assert.equal(label, project);
  const binding = compose("port", name, String(port));
  assert(/^127\.0\.0\.1:\d+$/.test(binding));
  return binding;
}
let started = false;
let child;
let interrupted = false;
function stop() {
  if (interrupted) return;
  interrupted = true;
  if (child && child.exitCode === null) {
    // Allow the isolated Edge profile and legacy API child to close first.
    if (child.connected) child.send("stop", () => {});
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGTERM");
    }, 10000).unref();
  }
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);
const protect = ["--require", join(lab, "no-env.cjs")];
const preload = [...protect, "--import", "tsx", "--import", pathToFileURL(join(lab, "guard.mjs")).href];
try {
  verify();
  copyFileSync(join(backend, "package.json"), join(cwd, "package.json"));
  const synthetic = {
    ...env,
    DOTENV_CONFIG_PATH: empty,
    PRISMA_GENERATE_SKIP_AUTOINSTALL: "1",
    CHECKPOINT_DISABLE: "1",
    DATABASE_URL: "postgresql://127.0.0.1:1/seysend_synthetic",
    REDIS_URL: "redis://127.0.0.1:1",
    PUBLIC_API_URL: "http://127.0.0.1:1",
    NODE_ENV: "test",
    JWT_ACCESS_SECRET: random(),
    JWT_MEDIA_SECRET: random(),
    WA_WEBHOOK_VERIFY_TOKEN: random(),
    WA_BUSINESS_ACCOUNT_ID: "900000000001",
    LAB_ROOT: lab,
    STORAGE_DRIVER: "local",
    MEDIA_DIR: join(cwd, "media"),
  };
  const schema = readFileSync(join(backend, "prisma/schema.prisma"), "utf8");
  const isolated = schema.replace(
    'provider = "prisma-client-js"',
    'provider = "prisma-client-js"\n  output = "./lab-client"',
  );
  assert(isolated !== schema);
  writeFileSync(join(cwd, "isolated.prisma"), isolated);
  execFileSync(
    process.execPath,
    [...protect, join(backend, "node_modules/prisma/build/index.js"), "generate", "--schema=isolated.prisma"],
    { env: synthetic, cwd, stdio: "pipe" },
  );
  const safety = spawnSync(process.execPath, [...preload, join(lab, "preflight.mjs")], {
    env: synthetic,
    cwd,
    stdio: "inherit",
  });
  assert(safety.status === 0);
  if (mode === "preflight" && existsSync(join(backend, "dist/src/startTemplateWorker.js"))) {
    // Exercise the actual built entry with all flags off and unreachable stores.
    const entry = pathToFileURL(join(backend, "dist/src/startTemplateWorker.js")).href;
    const smoke = spawnSync(
      process.execPath,
      [
        ...preload,
        "--input-type=module",
        "-e",
        `
      import {readFileSync} from "node:fs";
      await import(${JSON.stringify(entry)});
      if (readFileSync("template-worker.heartbeat","utf8")!==String(process.pid)) process.exit(1);
      process.emit("SIGTERM");
    `,
      ],
      { cwd, env: { ...synthetic, TEMP: cwd, TMP: cwd, TMPDIR: cwd }, timeout: 15000, stdio: "inherit" },
    );
    assert.equal(smoke.status, 0);
    console.log("PASS disabled compiled worker heartbeat and SIGTERM shutdown");
  }
  if (mode === "generate") {
    copyFileSync(join(backend, "package.json"), join(cwd, "package.json"));
    copyFileSync(join(backend, "prisma/schema.prisma"), join(cwd, "schema.prisma"));
    const r = spawnSync(
      process.execPath,
      [...protect, join(backend, "node_modules/prisma/build/index.js"), "generate", "--schema=schema.prisma"],
      {
        cwd,
        env: {
          ...env,
          PRISMA_GENERATE_SKIP_AUTOINSTALL: "1",
          CHECKPOINT_DISABLE: "1",
          DATABASE_URL: "postgresql://127.0.0.1:1/synthetic",
        },
        stdio: "inherit",
      },
    );
    process.exitCode = r.status ?? 1;
  } else if (mode !== "preflight" && !interrupted) {
    started = true;
    compose("up", "-d", "--pull", "never", "--wait", "--wait-timeout", "90");
    const db = address("db", 5432),
      redis = address("cache", 6379);
    const p = await port();
    const web = await port();
    assert.notEqual(p, web);
    Object.assign(env, {
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DOTENV_CONFIG_PATH: empty,
      PRISMA_HIDE_UPDATE_MESSAGE: "1",
      CHECKPOINT_DISABLE: "1",
      PRISMA_GENERATE_SKIP_AUTOINSTALL: "1",
      PORT: String(p),
      PUBLIC_API_URL: "http://127.0.0.1:" + p,
      EXPO_PUBLIC_API_URL: "http://127.0.0.1:" + p,
      CORS_ORIGINS: "http://127.0.0.1:" + web,
      DATABASE_URL: "postgresql://synthetic:" + dockerEnv.LAB_DB_PASSWORD + "@" + db + "/seysend_synthetic",
      REDIS_URL: "redis://" + redis,
      STORAGE_DRIVER: "local",
      MEDIA_DIR: join(cwd, "media"),
      JWT_ACCESS_SECRET: random(),
      JWT_MEDIA_SECRET: random(),
      WA_WEBHOOK_VERIFY_TOKEN: random(),
      WA_APP_SECRET: random(),
      WA_ACCESS_TOKEN: random(),
      WA_DRY_RUN: "false",
      WA_BUSINESS_ACCOUNT_ID: "900000000001",
      WA_PHONE_NUMBER_ID: "900000000002",
      LAB_MODE: mode,
      LAB_ROOT: lab,
      EXPO_NO_DOTENV: "1",
      EXPO_NO_TELEMETRY: "1",
      EXPO_OFFLINE: "1",
    });
    copyFileSync(join(backend, "package.json"), join(cwd, "package.json"));
    cpSync(join(backend, "prisma"), join(cwd, "prisma"), {
      recursive: true,
      filter: (path) => !path.endsWith(".env"),
    });
    assert(!existsSync(join(cwd, ".env")));
    console.log("Verified both running project labels and endpoints. Synthetic data only.");
    const entry =
      mode === "interrupt-test"
        ? ["-e", "process.send('ready'); setInterval(()=>{},1000)"]
        : [join(lab, (mode === "ui" ? "demo" : mode) + ".mjs")];
    child = spawn(process.execPath, [...preload, ...entry], {
      cwd,
      env,
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    if (mode === "interrupt-test") child.once("message", () => process.emit("SIGINT"));
    const [status] = await once(child, "close");
    if (mode === "interrupt-test") assert(interrupted && status === 130);
    else process.exitCode = interrupted ? 130 : (status ?? 1);
  }
} catch (error) {
  console.error(
    "Lab safety check or startup failed:",
    error.code ?? error.name,
    String(error.stack)
      .split("\n")
      .find((l) => l.includes("run.mjs:")) ?? "",
  );
  process.exitCode = 1;
} finally {
  try {
    if (started) {
      for (const kind of ["container", "volume", "network"]) {
        const ids = docker(
          kind,
          "ls",
          ...(kind === "container" ? ["-a"] : []),
          "-q",
          "--filter",
          "label=com.docker.compose.project=" + project,
        );
        for (const id of ids.split(/\s+/).filter(Boolean)) {
          const labels = kind === "container" ? ".Config.Labels" : ".Labels";
          assert.equal(
            docker(kind, "inspect", "--format", "{{index " + labels + ' "com.docker.compose.project"}}', id),
            project,
          );
          const name = docker(kind, "inspect", "--format", "{{.Name}}", id).replace(/^\//, "");
          const suffix = {
            container: ["-db-1", "-cache-1"],
            volume: ["_data", "_cache"],
            network: ["_default"],
          };
          assert(suffix[kind].some((s) => name === project + s));
        }
      }
      compose("down", "--volumes");
      for (const cmd of [
        ["ps", "-aq"],
        ["volume", "ls", "-q"],
        ["network", "ls", "-q"],
      ])
        assert.equal(docker(...cmd, "--filter", "label=com.docker.compose.project=" + project), "");
    }
  } catch {
    console.error("Lab Docker cleanup incomplete. Inspect this exact project only", project);
    process.exitCode = 1;
  }
  const now = lstatSync(cwd, { bigint: true });
  assert(now.isDirectory() && !now.isSymbolicLink() && now.ino === identity.ino && now.dev === identity.dev);
  assert.equal(realpathSync(cwd), join(realpathSync(lab), "dist", project));
  assert(/^seysend-tm-68b0710-[a-f0-9]{12}$/.test(project));
  rmSync(cwd, { recursive: true, force: false, maxRetries: 5, retryDelay: 250 });
  assert(!existsSync(cwd));
  console.log("PASS removed private lab directory", project);
}
