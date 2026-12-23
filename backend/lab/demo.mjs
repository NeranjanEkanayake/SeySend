import { cleanEnv } from "./guard.mjs";
import { createServer } from "node:http";
import { readFileSync, statSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, extname, sep } from "node:path";
import assert from "node:assert/strict";
import { config } from "../src/config.ts";
import { prisma } from "../src/lib/prisma.ts";
import { setup, ready, login, fail } from "./setup.mjs";
import { startTemplateWorker } from "../src/templateWorker.ts";

const web = process.env.CORS_ORIGINS;
const out = resolve("web");
const app = resolve(process.env.LAB_ROOT, "../../app");
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};
try {
  await setup(false);
  await prisma.conversation.create({
    data: {
      contact: { create: { name: "Sample visitor", phone: "15550101012" } },
      waPhoneNumberId: config.WA_PHONE_NUMBER_ID,
      lastMessageAt: new Date(),
      lastInboundAt: new Date(),
      messages: { create: { direction: "INBOUND", type: "TEXT", body: "Hello from the lab", status: "RECEIVED" } },
    },
  });
  Object.assign(config, {
    TEMPLATE_MANAGEMENT_ENABLED: true,
    TEMPLATE_SUBMISSION_ENABLED: true,
    TEMPLATE_STATUS_SYNC_ENABLED: true,
  });
  // The Metro transform cache can otherwise retain a previous run's API port.
  const temp = resolve("metro-temp");
  mkdirSync(temp);
  const build = spawnSync(
    process.execPath,
    [
      "--require",
      resolve(process.env.LAB_ROOT, "no-env.cjs"),
      "node_modules/expo/bin/cli",
      "export",
      "--platform",
      "web",
      "--output-dir",
      out,
      "--max-workers",
      "2",
    ],
    {
      cwd: app,
      env: { ...cleanEnv, TEMP: temp, TMP: temp, TMPDIR: temp, CI: "1", NODE_ENV: "production" },
      encoding: "utf8",
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  if (build.status !== 0) {
    console.error(
      "Offline Expo export failed",
      build.status,
      build.error?.code,
      (build.stderr ?? "")
        .split("\n")
        .filter((l) => !/token|secret|password|https?:|postgresql:|redis:/i.test(l))
        .slice(0, 6),
    );
    throw Error("No web build");
  }
  const matches = readdirSync(out, { recursive: true })
    .filter((f) => f.endsWith(".js"))
    .some((f) => readFileSync(resolve(out, f), "utf8").includes(config.PUBLIC_API_URL));
  assert(matches, "The exported bundle must target this run's isolated loopback API");
  await import("../src/server.ts");
  await import("../src/worker.ts");
  await ready();
  await startTemplateWorker();
  // Each profile gets a synthetic session from this disposable lab. No password is printed.
  const sessions = {};
  for (const role of ["OWNER", "ADMIN", "STAFF"]) sessions[role] = (await login(role)).refreshToken;
  const index = readFileSync(resolve(out, "index.html"), "utf8");
  const server = createServer((req, res) => {
    if (req.headers.host !== new URL(web).host) {
      res.writeHead(403).end();
      return;
    }
    const request = new URL(req.url, web);
    let path;
    try {
      path = resolve(out, "." + decodeURIComponent(request.pathname));
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!path.startsWith(out + sep) && path !== out) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${config.PUBLIC_API_URL} ${config.PUBLIC_API_URL.replace("http:", "ws:")}; frame-ancestors 'none'`,
    );
    if (existsSync(path) && statSync(path).isFile() && path !== resolve(out, "index.html")) {
      res.setHeader("Content-Type", types[extname(path)] ?? "application/octet-stream");
      res.end(readFileSync(path));
      return;
    }
    const role = request.searchParams.get("lab") ?? "OWNER";
    const session = Object.hasOwn(sessions, role) ? sessions[role] : null;
    if (session) delete sessions[role];
    res.setHeader("Content-Type", "text/html");
    res.end(
      session
        ? index.replace(
            "<head>",
            `<head><script>localStorage.setItem('cm.refreshToken',${JSON.stringify(session)});history.replaceState(null,'','/')</script>`,
          )
        : index,
    );
  });
  await new Promise((done) => server.listen(Number(new URL(web).port), done));
  if (process.env.LAB_MODE === "ui") {
    await (await import("./ui.mjs")).browser(web);
    process.exit(0);
  }
  console.log(
    "Synthetic local preview. Open once per role in separate browser profiles:",
    web,
    web + "/?lab=ADMIN",
    web + "/?lab=STAFF",
  );
  console.log("Simulated approval after 3s. Use Sync now to see it. Press Enter to stop this lab.");
  process.stdin.resume();
  process.stdin.once("data", () => process.exit(0));
} catch (e) {
  fail(e);
}
