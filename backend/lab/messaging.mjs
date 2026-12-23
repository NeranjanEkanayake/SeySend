import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { io } from "../../app/node_modules/socket.io-client/build/esm/index.js";
import { config } from "../src/config.ts";
import { prisma } from "../src/lib/prisma.ts";
import { api, until, url, check, users } from "./setup.mjs";
import { external, graphCalls } from "./guard.mjs";
import { logger } from "../src/lib/logger.ts";
import { processWebhook } from "../src/services/inbound.ts";

export async function webhook(changes, valid = true, waba = config.WA_BUSINESS_ACCOUNT_ID) {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: waba, changes }] });
  const signature = createHmac("sha256", config.WA_APP_SECRET).update(body).digest("hex");
  const r = await fetch(url + "/api/webhooks/whatsapp", {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "x-hub-signature-256": valid ? "sha256=" + signature : "invalid",
    },
  });
  assert.equal(r.status, valid ? 200 : 401);
}
export const incoming = (from, id, body) => ({
  field: "messages",
  value: {
    metadata: { phone_number_id: config.WA_PHONE_NUMBER_ID },
    messages: [{ from, id, type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body } }],
  },
});
export async function messaging({ owner, staff, admin }) {
  const socket = io(url, { path: "/api/socket.io", transports: ["websocket"], auth: { token: owner } });
  const received = [];
  socket.on("message:new", (m) => received.push(m));
  await until(() => socket.connected, "Socket.IO auth");
  const phone = "15550101002";
  const recorded = [];
  const original = { info: logger.info, warn: logger.warn, error: logger.error };
  try {
    logger.info = logger.warn = logger.error = (...args) => recorded.push(args);
    const sensitive = incoming(phone, "wamid.sensitive", "Verification 908172");
    sensitive.value.contacts = [{ wa_id: phone, profile: { name: "Synthetic Sender" } }];
    sensitive.value.messages.push({
      ...sensitive.value.messages[0],
      id: "wamid.unsupported",
      type: "unsupported",
      errors: [{ message: "synthetic-secret", error_data: { details: "synthetic-secret" } }],
    });
    const envelope = { object: "whatsapp_business_account", entry: [{ changes: [sensitive] }] };
    await processWebhook(envelope, 0);
    await processWebhook(envelope, 0);
    assert.equal(
      (await prisma.message.findUniqueOrThrow({ where: { waMessageId: "wamid.sensitive" } })).body,
      "Verification 908172",
    );
    assert.equal(await prisma.message.count({ where: { waMessageId: "wamid.unsupported" } }), 1);
    assert(
      recorded.length &&
        !/908172|synthetic-secret|Synthetic Sender|15550101002|wamid\.|Verification/.test(
          JSON.stringify(recorded),
        ),
    );
  } finally {
    Object.assign(logger, original);
  }
  check("inbound text, unsupported events and deduplication preserved without sensitive log data");
  const msg = incoming(phone, "wamid.in1", "Hello");
  await webhook([msg], false);
  await webhook([msg]);
  await until(() => received.some((m) => m.body === "Hello"), "real-time inbound");
  await webhook([msg]);
  const inbox = (await api("/conversations", staff)).conversations;
  const chat = inbox.find((c) => c.contact.phone === phone);
  assert(chat.windowOpen);
  assert((await api("/contacts", admin)).contacts.some((c) => c.phone === phone));
  const endpoint = "/conversations/" + chat.id + "/messages";
  const send = async (data) => {
    const { message } = await api(endpoint, staff, data, 202);
    return until(async () => {
      const row = await prisma.message.findUnique({ where: { id: message.id } });
      return row.status === "SENT" && row;
    }, "send " + data.kind);
  };
  const text = await send({ kind: "text", body: "Hello again" });
  for (const status of ["delivered", "read"]) {
    await webhook([{ field: "messages", value: { statuses: [{ id: text.waMessageId, status }] } }]);
    await until(
      () => prisma.message.count({ where: { id: text.id, status: status.toUpperCase() } }),
      "receipt " + status,
    );
  }
  const form = new FormData();
  form.append("file", new Blob(["synthetic"], { type: "text/plain" }), "local.txt");
  const upload = await fetch(url + "/api/uploads", {
    method: "POST",
    headers: { Authorization: "Bearer " + staff },
    body: form,
  });
  assert.equal(upload.status, 201);
  const document = await send({ kind: "media", uploadToken: (await upload.json()).uploadToken });
  assert.equal(document.waMediaId, "lab-media");
  const originalBody = external[0].components[0].text;
  external[0].components[0].text = "Hello {{1}}, date: {{2}}, time: {{3}}, venue: {{4}}.";
  const details = ["2027-01-25", "10:30 AM", "Main Hall"];
  const template = { kind: "template", name: "lab_reminder", language: "en_US", params: ["{{name}}", ...details] };
  const deliveries = () => graphCalls.filter((c) => c.payload?.template?.name === template.name)
    .map((c) => c.payload.template.components[0].parameters.map((p) => p.text));
  assert.equal((await api("/templates", staff)).templates[0].name, template.name);
  const direct = await send(template);
  assert.deepEqual(direct.templateParams, ["Customer", ...details]);
  assert.deepEqual(deliveries().at(-1), ["Customer", ...details]);
  await api("/conversations/" + chat.id + "/read", staff, {}, 204);
  check(
    "signed webhook, invalid signature, inbox, contacts, realtime, text, media, template, delivered and read",
  );
  const group = (await api("/groups", staff, { name: "Lab Group" }, 201)).group;
  const path = "/groups/" + group.id;
  const others = (await api("/groups", owner)).groups;
  assert(others.some((g) => g.id === group.id));
  await api("/groups/" + others.find((g) => g.id !== group.id).id, staff, null, 404);
  await api("/groups/export", staff, null, 403);
  for (const t of [owner, admin]) assert((await api("/groups/export", t)).byteLength > 100);
  const ids = [chat.contact.id];
  for (const suffix of ["3", "4", "5"]) {
    const c = await prisma.contact.create({
      data: { phone: "1555010100" + suffix, name: "Lab" + suffix, createdById: users.STAFF.id },
    });
    ids.push(c.id);
  }
  await api(path + "/members", staff, { contactIds: ids });
  await api(path + "/members/" + ids[3] + "/archive", staff, {});
  await webhook([incoming("15550101004", "wamid.stop", "STOP")]);
  await until(() => prisma.contact.count({ where: { id: ids[2], optedOutAt: { not: null } } }), "opt-out");
  const closed = (await api("/conversations/start", staff, { contactId: ids[1] })).conversation;
  await api("/conversations/" + closed.id + "/messages", staff, { kind: "text", body: "closed" }, 400);
  await api("/conversations/" + closed.id + "/messages", staff, template, 202);
  const opted = (await api("/conversations/start", staff, { contactId: ids[2] })).conversation;
  await api("/conversations/" + opted.id + "/messages", staff, template, 400);
  const { preview } = await api(path + "/broadcasts/preview", staff);
  assert.deepEqual(
    [preview.total, preview.optedOut, preview.windowOpen, preview.templateRequired],
    [3, 1, 1, 1],
  );
  for (const audience of ["all", "outside_window"]) {
    const { broadcast } = await api(path + "/broadcasts", staff, { ...template, audience }, 202);
    const result = await until(async () => {
      const b = await prisma.broadcast.findUnique({
        where: { id: broadcast.id },
        include: { messages: true },
      });
      return b.status === "COMPLETED" && b;
    }, "broadcast " + audience);
    const n = audience === "all" ? 2 : 1;
    assert.deepEqual([result.sentCount, result.skippedCount, result.messages.length], [n, 3 - n, 3]);
    assert.deepEqual(result.messages.find((m) => m.templateParams[0] === "Lab3").templateParams, ["Lab3", ...details]);
    for (const params of deliveries().slice(-n)) assert.deepEqual(params.slice(1), details);
  }
  assert(!graphCalls.some((c) => c.payload?.to === "15550101004" || c.payload?.to === "15550101005"));
  assert.equal(await prisma.message.count({ where: { waMessageId: "wamid.in1" } }), 1);
  external[0].components[0].text = originalBody;
  check("direct and bulk Graph parameter order for contact, date, time and venue");
  socket.close();
  check(
    "group scope, Excel permissions, closed window, opt-outs, archive, bulk audiences and personalization",
  );
}
