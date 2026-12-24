// Loaded before any application import. Keep all JS connections and listeners local.
import net from "node:net";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const env = process.env;
if (!env.LAB_ROOT || !/^seysend-tm-68b0710-[a-f0-9]{12}$/.test(process.cwd().split(/[\\/]/).at(-1)))
  throw Error("Run via backend/lab/run.mjs only");
assert.equal(env.NODE_ENV, "test");
assert.equal(env.WA_BUSINESS_ACCOUNT_ID, "900000000001");
assert.equal(env.STORAGE_DRIVER, "local");
export function assertClean() {
  assert(!Object.keys(env).some((k) => /^(SMTP_|S3_|GROUPS_EXPORT_EMAIL_TO|SEED_OWNER_)/.test(k)));
}
assertClean();
export const cleanEnv = { ...env };
const children = new Set();
export function trackChild(child) {
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}
function stopLabChild() {
  for (const child of children) if (child.exitCode === null) child.kill();
  process.exit(130);
}
if (process.send) {
  process.on("message", (message) => {
    if (message === "stop") stopLabChild();
  });
  process.on("disconnect", stopLabChild);
  process.once("SIGINT", stopLabChild);
  process.once("SIGTERM", stopLabChild);
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === "@prisma/client"
      ? { shortCircuit: true, url: pathToFileURL(resolve("lab-client/index.js")).href }
      : nextResolve(specifier, context);
  },
});
for (const key of ["DATABASE_URL", "REDIS_URL", "PUBLIC_API_URL"]) {
  const url = new URL(env[key]);
  assert.equal(url.hostname, "127.0.0.1");
  assert(url.port);
}
assert.equal(new URL(env.DATABASE_URL).pathname, "/seysend_synthetic");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const param = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof param === "object" ? param.host : args[1];
  if (host !== "127.0.0.1") throw Error("Lab blocked non-loopback connection");
  return connect.apply(this, args);
};
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, ...rest) {
  if (typeof port === "number" && typeof rest[0] !== "string") rest.unshift("127.0.0.1");
  return listen.call(this, port, ...rest);
};
const localFetch = globalThis.fetch;
export const graphCalls = [];
export const external = [
  {
    id: "10001",
    name: "lab_reminder",
    language: "en_US",
    category: "UTILITY",
    status: "APPROVED",
    components: [{ type: "BODY", text: "Welcome {{1}}, your reference is {{2}}." }],
  },
];
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input.url ?? input);
  if (url.hostname === "127.0.0.1") return localFetch(input, { ...init, redirect: "error" });
  if (url.origin !== "https://graph.facebook.com") throw Error("Blocked external fetch");
  const path = url.pathname.replace(/^\/v(?:23|26)\.0\//, "");
  const method = init.method ?? "GET";
  const payload = typeof init.body === "string" ? JSON.parse(init.body) : null;
  graphCalls.push({ path, method, payload });
  if (globalThis.mockGraph) {
    const response = await globalThis.mockGraph({ path, method, payload, url, init });
    if (response) return response;
  }
  if (/^9000000000(?:02|12|13)\/messages$/.test(path))
    return Response.json({ messages: [{ id: "wamid.lab." + randomUUID() }] });
  if (/^9000000000(?:02|12|13)\/media$/.test(path)) return Response.json({ id: "lab-media" });
  if (path === "900000000001/message_templates" && method === "GET") return Response.json({ data: external });
  if (path === "900000000001/message_templates" && method === "POST") {
    const item = { ...payload, id: String(10001 + external.length), status: "PENDING" };
    external.push(item);
    if (["demo", "ui"].includes(env.LAB_MODE))
      setTimeout(() => {
        item.status = "APPROVED";
      }, 3000);
    return Response.json({ id: item.id, status: item.status, category: item.category });
  }
  if (method === "GET" && external.some((t) => t.id === path))
    return Response.json(external.find((t) => t.id === path));
  if (method === "GET" && /^\d+$/.test(path))
    return Response.json({ error: { code: 100, message: "Object does not exist" } }, { status: 404 });
  throw Error("Unexpected mock Graph request");
};
