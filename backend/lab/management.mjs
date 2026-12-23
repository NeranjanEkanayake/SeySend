import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { api, check, users, until, login } from "./setup.mjs";
import { webhook, incoming } from "./messaging.mjs";
import { external, graphCalls } from "./guard.mjs";
import { config } from "../src/config.ts";
import { prisma } from "../src/lib/prisma.ts";
import {
  processSubmission,
  recoverInterrupted,
  matchesDefinition,
  resolveUnknown,
} from "../src/services/templateSubmission.ts";
import { startTemplateWorker } from "../src/templateWorker.ts";
import { reconcile } from "../src/services/templateSync.ts";
import { createRedis } from "../src/lib/redis.ts";
import { acquireSlot, bumpPickerCacheVersion } from "../src/whatsapp/templateBudget.ts";
import { GraphFailure } from "../src/whatsapp/catalog.ts";
import { pendingHint, acknowledgeHint, signalTemplateChange } from "../src/queues/templateHints.ts";
import { characterCount, suggestVariable } from "../../app/src/lib/templateVariables.ts";

const sampleBody =
  "Dear {{1}}, date: {{2}}, at {{3}}, amount: {{4}}, email: {{5}}, phone: {{6}}, link: {{7}}, order: {{8}}, quantity: {{9}}, other: {{10}}.";
assert.deepEqual(
  Array.from({ length: 10 }, (_, index) => suggestVariable(sampleBody, index).kind),
  ["name", "date", "time", "amount", "email", "phone", "url", "reference", "number", "text"],
);
assert.equal(suggestVariable("வணக்கம் {{1}}!", 0).kind, "name");
assert.equal(suggestVariable("ආයුබෝවන් {{1}}!", 0).kind, "name");
import { webhookQueue } from "../src/queues/index.ts";
import { draft, metaPayload, storedDraft } from "../src/whatsapp/templateValidation.ts";
import { capabilities, submissionEnabled } from "../src/auth/templatePermissions.ts";
import bcrypt from "bcryptjs";
import { password as labPassword } from "./setup.mjs";
const path = "/template-management";
const data = {
  name: "lab_update",
  category: "UTILITY",
  language: "en",
  body: "Hi {{1}}, your order {{2}} is ready.",
  samples: ["Sample", "A123"],
};
const posts = () => graphCalls.filter((c) => c.method === "POST" && c.path.endsWith("/message_templates"));
const venue = suggestVariable("Venue: {{1}}.", 0);
assert.deepEqual(venue, { kind: "venue", label: "Venue" });
assert.equal(suggestVariable("இடம்: {{1}}.", 0).kind, "venue");
assert.equal(suggestVariable("ස්ථානය: {{1}}.", 0).kind, "venue");
const limits = { name: "x".repeat(512), body: "த".repeat(1023) + "😀", header: "ක".repeat(60), footer: "😀".repeat(60) };
for (const category of ["UTILITY", "MARKETING"]) {
  const input = draft.parse({ ...data, ...limits, samples: [], category });
  assert.equal(metaPayload(input).message_send_ttl_seconds, 43200);
  for (const [key, value] of Object.entries(limits)) {
    assert.equal(characterCount(value), {name:512,body:1024,header:60,footer:60}[key]);
    assert(!draft.safeParse({ ...input, [key]: value + "x" }).success);
    assert(!draft.safeParse({ ...input, [key]: value + " " }).success);
  }
}
assert.equal(draft.parse({ ...data, variables: [venue, venue] }).variables[0].kind, "venue");
check("Unicode, exact limits and overflow, venue hints and mandatory TTL for both payloads");
const byId = (id) => prisma.managedTemplate.findUniqueOrThrow({ where: { id } });
const confirm = { revision: 1, confirmed: true };
const event = (status, item) => ({
  field: "message_template_status_update",
  value: {
    event: status,
    message_template_id: Number(item.id),
    message_template_name: item.name,
    message_template_language: item.language,
  },
});
export async function management({ owner, admin, staff }) {
  assert.equal(await startTemplateWorker(), undefined);
  config.TEMPLATE_MANAGEMENT_ENABLED = true;
  const refreshed = await api("/auth/refresh", null, { refreshToken: (await login("OWNER")).refreshToken });
  assert.equal(refreshed.user.templateManagement, true);
  const adminSession = await login("ADMIN");
  const select = prisma.managedTemplate.findMany;
  prisma.managedTemplate.findMany = (args) => {
    assert(args.take > 0 && args.take <= 20);
    return select.call(prisma.managedTemplate, args);
  };
  const oldCount = await prisma.managedTemplate.count();
  const list = await api(path, owner);
  prisma.managedTemplate.findMany = select;
  assert.equal(list.items[0].workflow, "EXTERNAL");
  assert.deepEqual(list.languages, { en: "English", ta: "Tamil (தமிழ்)", si_LK: "Sinhala (සිංහල)" });
  assert.deepEqual(Object.keys(list.draftOnly), []);
  assert(list.locales.includes("en_US"));
  assert.equal(await prisma.managedTemplate.count(), oldCount);
  assert.equal((await api("/auth/me", owner)).user.templateManagement, true);
  await api(path, admin, null, 403);
  await api(path, staff, null, 403);
  await api(path, staff, data, 403);
  await api(path + "/sync", owner, {}, 403);
  const grant = (enabled, canEdit = false, canSubmit = false) =>
    api(path + "/permissions/" + users.ADMIN.id, owner, { enabled, canEdit, canSubmit }, 204, "PATCH");
  await grant(true);
  const rotated = await api("/auth/refresh", null, { refreshToken: adminSession.refreshToken });
  assert.equal(rotated.user.templateManagement, true);
  await api(path, admin);
  await api(path, admin, data, 403);
  await api(path + "/audit", admin, null, 403);
  await grant(true, true);
  for (const invalid of [
    { name: "Invalid Name" },
    { language: "xx" },
    ...["en_US", "en_GB", "hi", "es", "fr", "ar", "si", "si_lk"].map((language) => ({ language })),
    { category: "AUTHENTICATION" },
    { body: "Hello {{name}}" },
    { body: "Hello {{1}} and {{3}}." },
    { body: "Hello {{1}} {{2}}." },
    { samples: [] },
    { header: "h".repeat(61) },
    { footer: "f".repeat(61) },
    { header: "Hello {{1}}" },
    { footer: "x\ny" },
    { message_send_ttl_seconds: 1 },
    { variables: [{ label: "One", kind: "text" }] },
    ...["test@invalid", "HTTPS://invalid.invalid", "1234567", "{example}", "a\tb", " ", "x".repeat(101)].map(
      (value) => ({ samples: [value, "OK"] }),
    ),
    { wabaId: "another" },
    { phoneNumberId: "1" },
    { accessToken: "invalid" },
    { components: [] },
  ])
    await api(path, admin, { ...data, ...invalid }, 400);
  const create = async (name, who = owner) => (await api(path, who, { ...data, name }, 201)).item;
  const draft = await create("discard_me", admin);
  const edit = path + "/" + draft.id;
  await api(edit, admin, { ...data, language: "en_US", revision: 1 }, 409, "PATCH");
  await api(edit, admin, { ...data, name: "revised", revision: 1 }, 200, "PATCH");
  await api(edit, admin, { ...data, revision: 1 }, 409, "PATCH");
  await api(edit, admin, { revision: 2 }, 204, "DELETE");
  await api(edit, owner, null, 404);
  const legacy = { ...data, name: "legacy_draft", language: "en_GB" };
  const saved = await prisma.managedTemplate.create({
    data: { ...legacy, wabaId: config.WA_BUSINESS_ACCOUNT_ID, createdById: users.ADMIN.id },
  });
  const legacyUrl = path + "/" + saved.id;
  await api(legacyUrl, admin, { ...legacy, language: "fr", revision: 1 }, 409, "PATCH");
  await api(legacyUrl, admin, { ...legacy, body: "Updated " + legacy.body, revision: 1 }, 200, "PATCH");
  assert.equal((await byId(saved.id)).language, "en_GB");
  const tamil = {
    ...data,
    language: "ta",
    header: "H".repeat(60),
    footer: "F".repeat(60),
    variables: [
      { label: "Recipient", kind: "name" },
      { label: "Order number", kind: "reference" },
    ],
    body: "வணக்கம் {{1}}, உங்கள் ஆர்டர் {{2}} தயார்.",
    samples: ["குமார்", "மாதிரி"],
  };
  const sinhala = {
    ...data,
    language: "si_LK",
    body: "ආයුබෝවන් {{1}}, ඔබගේ ඇණවුම {{2}} සූදානම්.",
    samples: ["නිමල්", "උදාහරණය"],
  };
  const saveAndRead = async (definition) => {
    const created = (await api(path, admin, definition, 201)).item;
    const record = (await api(path + "/" + created.id, admin)).item;
    const { name, language, category, body, samples } = record;
    const stored = storedDraft.parse({
      name,
      language,
      category,
      body,
      samples,
      ...(record.header && { header: record.header }),
      ...(record.footer && { footer: record.footer }),
      ...(record.variables.length && { variables: record.variables }),
    });
    assert.deepEqual(stored, definition);
    assert.deepEqual(JSON.parse(JSON.stringify(metaPayload(stored))), {
      name,
      language,
      category,
      message_send_ttl_seconds: 43200,
      components: [
        ...(definition.header ? [{ type: "HEADER", format: "TEXT", text: definition.header }] : []),
        { type: "BODY", text: body, example: { body_text: [samples] } },
        ...(definition.footer ? [{ type: "FOOTER", text: definition.footer }] : []),
      ],
    });
    return record;
  };
  const local = await saveAndRead(sinhala);
  const item = await saveAndRead(tamil);
  const submit = path + "/" + item.id + "/submit";
  const disabledErr = await api(submit, owner, confirm, 403);
  assert.match(disabledErr.error, /disabled in server configuration/i);
  config.TEMPLATE_SUBMISSION_ENABLED = true;
  config.NODE_ENV = "production";
  assert(submissionEnabled());
  // Verify two active Owners both automatically get full management & submission capabilities in production
  const owner2User = await prisma.user.create({
    data: {
      name: "Lab OWNER 2",
      role: "OWNER",
      email: "owner2@synthetic.test",
      passwordHash: await bcrypt.hash(labPassword, 10),
    },
  });
  const owner2 = (await api("/auth/login", null, { email: "owner2@synthetic.test", password: labPassword })).accessToken;
  const o1Caps = await capabilities({ id: users.OWNER.id, role: "OWNER" });
  const o2Caps = await capabilities({ id: owner2User.id, role: "OWNER" });
  assert.deepEqual(o1Caps, { owner: true, edit: true, submit: true, sync: false });
  assert.deepEqual(o2Caps, { owner: true, edit: true, submit: true, sync: false });
  assert.equal((await api("/auth/me", owner2)).user.templateManagement, true);
  // Owner 2 can view templates, create a draft, edit it, and submit it without any pilot env var
  await api(path, owner2);
  const owner2Draft = await create("owner2_draft", owner2);
  await api(path + "/" + owner2Draft.id, owner2, { ...data, name: "owner2_draft", revision: 1 }, 200, "PATCH");
  const owner2Submit = await api(path + "/" + owner2Draft.id + "/submit", owner2, { revision: 2, confirmed: true }, 202);
  assert(owner2Submit.submissionId);
  await processSubmission(owner2Submit.submissionId);
  assert.equal((await byId(owner2Draft.id)).workflow, "SUBMITTED");
  // Version guard remains enforced in production
  config.WA_GRAPH_VERSION = "v99.0";
  assert(!submissionEnabled());
  config.WA_GRAPH_VERSION = "v26.0";
  // Unauthorized Admin and Staff receive meaningful 403 explanations (not generic "Forbidden")
  const adminNoSubmit = await api(submit, admin, confirm, 403);
  assert.match(adminNoSubmit.error, /permission to submit/i);
  const staffDenied = await api(path, staff, null, 403);
  assert.match(staffDenied.error, /Owners and authorized Admins/i);
  // Granted Admin can submit in production without any pilot env var
  await grant(true, true, true);
  const siQueued = await api(path + "/" + local.id + "/submit", admin, confirm, 202);
  assert(siQueued.submissionId);
  await processSubmission(siQueued.submissionId);
  assert.equal((await byId(local.id)).workflow, "SUBMITTED");
  const siPost = posts().find((p) => p.payload.name === sinhala.name);
  assert.equal(siPost.payload.language, "si_LK");
  assert.equal(siPost.payload.message_send_ttl_seconds, 43200);
  graphCalls.length = 0;
  config.NODE_ENV = "test";
  check("two active Owners, granted Admin, meaningful 403 messages, v26.0 guard, and Sinhala si_LK submission payload");
  const held = await create("revoked", admin);
  const queued = await api(path + "/" + held.id + "/submit", admin, confirm, 202);
  await grant(false);
  assert(!(await api("/auth/refresh", null, { refreshToken: rotated.refreshToken })).user.templateManagement);
  check("refresh respects Owner, Admin grant and revocation");
  await api(path, admin, null, 403);
  await processSubmission(queued.submissionId);
  assert.equal((await byId(held.id)).workflow, "SUBMISSION_FAILED");
  assert.equal(posts().length, 0);
  check(
    "owner-only grants, explicit admin edit and submission rights, immediate revocation, staff denial, validation, stale edits, discard and flags",
  );

  const calls = await Promise.all(
    [1, 2].map(async () =>
      fetch(process.env.PUBLIC_API_URL + "/api" + submit, {
        method: "POST",
        headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
        body: JSON.stringify(confirm),
      }),
    ),
  );
  assert.deepEqual(calls.map((r) => r.status).sort(), [202, 409]);
  const id = (await calls.find((r) => r.status === 202).json()).submissionId;
  assert.equal((await byId(item.id)).workflow, "SUBMITTING");
  assert.equal(posts().length, 0);
  let beats = 0;
  const evidence = await prisma.templateAudit.create({
    data: {
      wabaId: config.WA_BUSINESS_ACCOUNT_ID,
      actorId: users.OWNER.id,
      action: "owner.reclassified.UTILITY.MARKETING",
      entityId: "old_resolution",
      createdAt: new Date(0),
    },
  });
  const worker = await startTemplateWorker(() => beats++);
  await until(async () => (await byId(item.id)).workflow === "SUBMITTED", "outbox recovery");
  await processSubmission(id);
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].payload.language, "ta");
  assert.equal(posts()[0].payload.message_send_ttl_seconds, 43200);
  assert.equal(posts()[0].payload.variables, undefined);
  assert.deepEqual(posts()[0].payload.components[1], {
    type: "BODY",
    text: tamil.body,
    example: { body_text: [tamil.samples] },
  });
  await api(path + "/" + item.id, owner, { revision: 1 }, 409, "DELETE");
  const remote = external.find((t) => t.name === item.name && t.language === tamil.language);
  const snapshot = (await prisma.templateSubmission.findUniqueOrThrow({ where: { id } })).snapshot;
  assert.deepEqual(snapshot, { ...tamil, message_send_ttl_seconds: 43200 });
  assert(matchesDefinition(remote, snapshot));
  for (const index of [0, 1, 2]) {
    const mismatch = structuredClone(remote);
    mismatch.components[index].text += "!";
    assert(!matchesDefinition(mismatch, snapshot));
  }
  assert(!matchesDefinition({ ...remote, message_send_ttl_seconds: 3600 }, snapshot));
  check(
    "static header/footer boundaries, frozen input metadata, complete matching and mandatory 12-hour TTL",
  );
  assert.equal((await byId(item.id)).metaId, remote.id);
  assert(!(await api("/templates?refresh=1", staff)).templates.some((t) => t.name === item.name));
  check(
    "concurrent submissions, durable pending work during worker outage, real BullMQ recovery, single POST, immutable submitted definition",
  );
  const redis = createRedis();
  const hook = event("REJECTED", remote);
  await webhook([hook]);
  assert.equal(await pendingHint(), undefined);
  config.TEMPLATE_STATUS_WEBHOOK_ENABLED = true;
  await webhook([hook], true, "999");
  assert.equal(await pendingHint(), undefined);
  const mix = incoming("15550101002", "wamid.mixed", "Mixed delivery");
  remote.status = "APPROVED";
  const sentCount = graphCalls.filter((c) => c.path.endsWith("/messages")).length;
  await webhook([{ field: hook.field, value: {} }, hook, hook, mix]);
  await until(
    () => prisma.message.count({ where: { waMessageId: "wamid.mixed" } }),
    "mixed webhook delivery",
  );
  await until(async () => (await byId(item.id)).metaStatus === "APPROVED", "webhook recovery");
  assert.equal(graphCalls.filter((c) => c.path.endsWith("/messages")).length, sentCount);
  const picked = (await api("/templates?refresh=1", staff)).templates.find((t) => t.name === item.name);
  assert.deepEqual(picked.variables, tamil.variables);
  assert.equal(picked.header, tamil.header);
  assert.equal(picked.footer, tamil.footer);
  assert(!("samples" in picked));
  config.TEMPLATE_STATUS_SYNC_ENABLED = true;
  await api(path + "/sync", owner, {});
  assert.equal(
    await prisma.templateStatusEvent.count({ where: { templateId: item.id, status: "APPROVED" } }),
    1,
  );
  remote.status = "REJECTED";
  remote.rejected_reason = "INCORRECT_CATEGORY";
  await api(path + "/sync", owner, {});
  assert.equal((await byId(item.id)).rejection, "INCORRECT_CATEGORY");
  remote.status = "UNRECOGNIZED";
  await reconcile("manual");
  assert.equal((await byId(item.id)).metaStatus, "UNRECOGNIZED");
  const filter = await api(
    path + "?search=lab_update&language=ta&category=UTILITY&status=UNRECOGNIZED&page=1",
    owner,
  );
  assert.equal(filter.total, 1);

  // External deletion synchronization: PENDING_DELETION, DELETED, absent from complete collection,
  // temporary API failure, incomplete pagination, local draft preservation, and multilingual isolation.
  const keptDraft = await create("unsubmitted_keep", owner);
  const multiEn = await prisma.managedTemplate.create({
    data: {
      wabaId: config.WA_BUSINESS_ACCOUNT_ID,
      name: "multi_del",
      language: "en",
      category: "UTILITY",
      body: "Hi {{1}}, hello.",
      samples: ["Sample"],
      workflow: "SUBMITTED",
      metaId: "90011",
      metaStatus: "APPROVED",
      createdById: users.OWNER.id,
    },
  });
  const multiTa = await prisma.managedTemplate.create({
    data: {
      wabaId: config.WA_BUSINESS_ACCOUNT_ID,
      name: "multi_del",
      language: "ta",
      category: "UTILITY",
      body: "வணக்கம் {{1}}, நன்றி.",
      samples: ["குமார்"],
      workflow: "SUBMITTED",
      metaId: "90012",
      metaStatus: "APPROVED",
      createdById: users.OWNER.id,
    },
  });
  const multiSi = await prisma.managedTemplate.create({
    data: {
      wabaId: config.WA_BUSINESS_ACCOUNT_ID,
      name: "multi_del",
      language: "si_LK",
      category: "UTILITY",
      body: "ආයුබෝවන් {{1}}, ස්තූතියි.",
      samples: ["නිමල්"],
      workflow: "SUBMITTED",
      metaId: "90013",
      metaStatus: "PENDING",
      createdById: users.OWNER.id,
    },
  });
  external.push(
    { id: "90011", name: "multi_del", language: "en", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", text: "Hi {{1}}, hello." }] },
    { id: "90012", name: "multi_del", language: "ta", category: "UTILITY", status: "PENDING_DELETION", components: [{ type: "BODY", text: "வணக்கம் {{1}}, நன்றி." }] },
    { id: "90013", name: "multi_del", language: "si_LK", category: "UTILITY", status: "DELETED", components: [{ type: "BODY", text: "ආයුබෝවන් {{1}}, ස්තූතියි." }] },
  );
  // 1) Temporary API failure (503) must NOT mark anything deleted
  globalThis.mockGraph = ({ method, path: p }) =>
    method === "GET" && p.endsWith("/message_templates") ? new Response("", { status: 503 }) : undefined;
  await assert.rejects(() => reconcile("schedule"));
  assert.equal((await byId(multiTa.id)).discardedAt, null);
  assert.equal((await byId(multiSi.id)).discardedAt, null);
  // 2) Incomplete pagination (page 2 fails) must NOT mark anything deleted
  globalThis.mockGraph = ({ method, path: p, url }) => {
    if (method !== "GET" || !p.endsWith("/message_templates")) return;
    if (url.searchParams.has("after")) return new Response("", { status: 503 });
    return Response.json({ data: [external[0]], paging: { next: "https://graph.facebook.com/next", cursors: { after: "p2" } } });
  };
  await assert.rejects(() => reconcile("schedule"));
  assert.equal((await byId(multiEn.id)).discardedAt, null);
  assert.equal((await byId(multiTa.id)).discardedAt, null);
  globalThis.mockGraph = undefined;
  // 3) Complete sync: PENDING_DELETION stays visible with updated status; DELETED is soft-deleted
  await reconcile("schedule");
  assert.equal((await byId(multiTa.id)).metaStatus, "PENDING_DELETION");
  assert.equal((await byId(multiTa.id)).discardedAt, null);
  assert.equal((await byId(multiSi.id)).metaStatus, "DELETED");
  assert.notEqual((await byId(multiSi.id)).discardedAt, null);
  assert.equal((await byId(multiEn.id)).discardedAt, null);
  // 4) Remove Tamil variant (90012) from collection:
  // 4a) If Meta direct lookup still reports it present (collection lag), do NOT mark deleted.
  const taIdx = external.findIndex((t) => t.id === "90012");
  external.splice(taIdx, 1);
  globalThis.mockGraph = ({ method, path: p }) =>
    method === "GET" && p === "90012"
      ? Response.json({ id: "90012", status: "PENDING_DELETION" })
      : undefined;
  await reconcile("schedule");
  assert.equal((await byId(multiTa.id)).discardedAt, null);
  assert.equal((await byId(multiTa.id)).metaStatus, "PENDING_DELETION");
  // 4b) Permission errors, invalid parameters, and outages must NEVER count toward absence tracking.
  const taAbsenceKey = `templates:absent:{${config.WA_BUSINESS_ACCOUNT_ID}}:90012`;
  for (const errRes of [
    () => new Response("", { status: 503 }),
    () => Response.json({ error: { code: 10, message: "Application does not have permission" } }, { status: 403 }),
    () => Response.json({ error: { code: 190, message: "Invalid OAuth access token" } }, { status: 401 }),
    () => Response.json({ error: { code: 200, message: "Permissions error" } }, { status: 400 }),
    () => Response.json({ error: { code: 100, error_subcode: 2500, message: "Invalid parameter" } }, { status: 400 }),
  ]) {
    globalThis.mockGraph = ({ method, path: p }) =>
      method === "GET" && p === "90012" ? errRes() : undefined;
    await reconcile("schedule");
    assert.equal((await byId(multiTa.id)).discardedAt, null);
    assert.equal(await redis.get(taAbsenceKey), null);
  }
  // 4c) Template submitted while sync is in-flight (updatedAt >= sync start) must NOT be marked deleted.
  let duringSyncRow = null;
  let checkedFreshId = false;
  globalThis.mockGraph = async ({ method, path: p }) => {
    if (method === "GET" && p === "90012")
      return Response.json({ id: "90012", status: "PENDING_DELETION" });
    if (method === "GET" && p === "90014") {
      checkedFreshId = true;
      return Response.json({ error: { code: 100, message: "Object does not exist" } }, { status: 404 });
    }
    if (method === "GET" && p.endsWith("/message_templates") && !duringSyncRow) {
      duringSyncRow = await prisma.managedTemplate.create({
        data: {
          wabaId: config.WA_BUSINESS_ACCOUNT_ID,
          name: "fresh_during_sync",
          language: "en",
          category: "UTILITY",
          body: "Fresh {{1}}.",
          samples: ["One"],
          workflow: "SUBMITTED",
          metaId: "90014",
          metaStatus: "PENDING",
          createdById: users.OWNER.id,
        },
      });
      return Response.json({ data: external });
    }
  };
  await reconcile("schedule");
  assert.equal((await byId(duringSyncRow.id)).discardedAt, null);
  assert.equal(checkedFreshId, false);
  await prisma.managedTemplate.delete({ where: { id: duringSyncRow.id } });
  globalThis.mockGraph = undefined;
  // 4d) Ambiguous 404 / code 100 on first cycle records absence in Redis but does NOT soft-delete.
  await reconcile("schedule");
  assert.equal((await byId(multiTa.id)).discardedAt, null);
  assert.notEqual(await redis.get(taAbsenceKey), null);
  // Immediate second cycle (within 5-min separation window) STILL does NOT soft-delete.
  await reconcile("manual", users.OWNER.id);
  assert.equal((await byId(multiTa.id)).discardedAt, null);
  // 4e) Reappearance resets absence tracking in Redis.
  globalThis.mockGraph = ({ method, path: p }) =>
    method === "GET" && p === "90012"
      ? Response.json({ id: "90012", status: "PENDING_DELETION" })
      : undefined;
  await reconcile("schedule");
  assert.equal((await byId(multiTa.id)).discardedAt, null);
  assert.equal(await redis.get(taAbsenceKey), null);
  globalThis.mockGraph = undefined;
  // 4f) Disappears again: Cycle 1 sets Redis tracker, Cycle 2 after >= 5 min confirms deletion.
  await reconcile("schedule");
  assert.equal((await byId(multiTa.id)).discardedAt, null);
  assert.notEqual(await redis.get(taAbsenceKey), null);
  // Simulate >= 5 minutes elapsed before next complete sync cycle.
  await redis.set(taAbsenceKey, String(Date.now() - 6 * 60_000), "EX", 3600);
  await reconcile("manual", users.OWNER.id);
  assert.equal((await byId(multiTa.id)).metaStatus, "DELETED");
  assert.notEqual((await byId(multiTa.id)).discardedAt, null);
  assert.equal(await redis.get(taAbsenceKey), null);
  assert.equal((await byId(multiEn.id)).discardedAt, null);
  assert.equal((await byId(keptDraft.id)).discardedAt, null);
  assert.equal((await byId(keptDraft.id)).workflow, "DRAFT");
  // Active management list and sending picker exclude deleted variants while preserving English & history
  const activeMulti = await api(path + "?search=multi_del&page=1", owner);
  assert.deepEqual(activeMulti.items.map((i) => i.language), ["en"]);
  const pickerAfter = (await api("/templates", staff)).templates.filter((t) => t.name === "multi_del");
  assert.deepEqual(pickerAfter.map((t) => t.language), ["en"]);
  assert(await prisma.templateStatusEvent.count({ where: { templateId: multiTa.id, status: "DELETED" } }));
  assert(await prisma.templateAudit.count({ where: { entityId: multiTa.id, action: "status.DELETED" } }));
  // 5) Cross-container picker cache invalidation via Redis version key (no in-process clearTemplateCache call, no ?refresh=1)
  const enIdx = external.findIndex((t) => t.id === "90011");
  external.splice(enIdx, 1);
  // Still cached before Redis version bump (within 5-min TTL)
  assert.equal((await api("/templates", staff)).templates.filter((t) => t.name === "multi_del").length, 1);
  // Simulate separate template-worker container bumping the shared Redis picker cache version
  await bumpPickerCacheVersion();
  // Next GET /api/templates (without ?refresh=1) must immediately observe the invalidation and drop multiEn
  assert.equal((await api("/templates", staff)).templates.filter((t) => t.name === "multi_del").length, 0);
  check("external deletion (PENDING_DELETION, DELETED, absent confirmation, lag/in-flight safety), cross-container picker cache invalidation, local draft & multilingual preservation");

  assert((await api(path + "/audit", owner)).events.length > 0);
  await redis.quit();
  await worker.close();
  assert(beats > 0);
  assert(await prisma.templateAudit.findUnique({ where: { id: evidence.id } }));
  await worker.close();
  await until(async () => !(await pendingHint()), "successful wake-up acknowledgement");
  const envelope = {
    object: "whatsapp_business_account",
    entry: [{ id: config.WA_BUSINESS_ACCOUNT_ID, changes: [hook] }],
  };
  const enqueue = webhookQueue.add;
  webhookQueue.add = async () => {
    throw Error("simulated Redis failure");
  };
  try {
    await assert.rejects(webhook([hook]), /./);
  } finally {
    webhookQueue.add = enqueue;
  }
  const first = await until(pendingHint, "wake-up stored without runner");
  await signalTemplateChange(envelope);
  await until(async () => (await pendingHint()) !== first, "coalesced wake-up");
  await acknowledgeHint(first);
  const latest = await pendingHint();
  assert(latest && latest !== first);
  await acknowledgeHint(latest);
  assert.equal(await pendingHint(), undefined);
  check("worker heartbeat, idempotent shutdown and durable wake-ups during overlapping sync");
  // Hold the older HTTP response until a second reconciliation has started.
  // Its completion timestamp must not suppress the newer withdrawal.
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let reads = 0;
  globalThis.mockGraph = async ({ method, path }) => {
    if (method !== "GET" || !path.endsWith("/message_templates")) return;
    const result = Response.json({ data: external });
    if (++reads === 1) {
      started.resolve();
      await release.promise;
    }
    return result;
  };
  try {
    remote.status = "APPROVED";
    const older = reconcile("manual");
    await started.promise;
    remote.status = "PAUSED";
    const newer = reconcile("webhook");
    await new Promise((resolve) => setTimeout(resolve, 25));
    release.resolve();
    await Promise.all([older, newer]);
    assert.equal(reads, 2);
    const actual = (await byId(item.id)).metaStatus;
    if (actual !== "PAUSED") console.error("Overlap regression: expected PAUSED, observed", actual);
    assert.equal(actual, "PAUSED");
  } finally {
    release.resolve();
    globalThis.mockGraph = undefined;
  }
  check("overlapping manual and webhook sync preserve the newer withdrawal");
  check(
    "signed WABA hints, mixed events, stale and duplicate events, status polling, rejection, unknown status, filters, old picker and no automatic send",
  );

  const queue = async (name) => {
    const t = await create(name);
    const { submissionId } = await api(path + "/" + t.id + "/submit", owner, confirm, 202);
    return { t, submissionId };
  };
  const disabled = await queue("paused");
  config.TEMPLATE_SUBMISSION_ENABLED = false;
  await processSubmission(disabled.submissionId);
  assert.equal(posts().length, 1);
  config.TEMPLATE_SUBMISSION_ENABLED = true;
  external.push({ ...external[0], id: "773", name: legacy.name, language: legacy.language });
  await api(legacyUrl + "/submit", owner, { ...confirm, revision: 2 }, 400);
  assert.equal((await byId(saved.id)).language, "en_GB");
  assert.equal((await byId(saved.id)).workflow, "DRAFT");
  const collision = await queue("existing_remote");
  external.push({ ...external[0], id: "774", name: collision.t.name, language: "en" });
  await processSubmission(collision.submissionId);
  assert.equal((await byId(collision.t.id)).workflow, "SUBMISSION_FAILED");
  assert.equal(posts().length, 1);
  const ambiguous = await queue("ambiguous");
  globalThis.mockGraph = ({ method, path }) => {
    if (method === "POST" && path.endsWith("/message_templates"))
      throw new DOMException("timeout", "TimeoutError");
  };
  await processSubmission(ambiguous.submissionId);
  await processSubmission(ambiguous.submissionId);
  assert.equal(posts().length, 2);
  assert.equal((await byId(ambiguous.t.id)).workflow, "SUBMISSION_UNKNOWN");
  const resolve = path + "/" + ambiguous.t.id + "/resolve";
  external.push({
    ...data,
    name: "ambiguous",
    id: "777",
    message_send_ttl_seconds: 43200,
    status: "PENDING",
    components: [{ type: "BODY", text: "Unrelated" }],
  });
  await api(resolve, owner, { revision: 1, decision: "confirm_match" }, 409);
  assert.equal((await byId(ambiguous.t.id)).metaId, null);
  external.at(-1).components[0].text = data.body;
  external.at(-1).category = "MARKETING";
  const candidate = external.at(-1);
  assert(
    matchesDefinition(
      { ...candidate, category: "UTILITY" },
      { ...data, name: candidate.name, category: "MARKETING" },
    ),
  );
  for (const mismatch of [
    { category: "AUTHENTICATION" },
    { language: "ta" },
    { name: "different" },
    { components: [...candidate.components, { type: "HEADER" }] },
    { components: [{ ...candidate.components[0], example: { body_text: [["wrong"]] } }] },
  ])
    assert(!matchesDefinition({ ...candidate, ...mismatch }, { ...data, name: candidate.name }));
  const original = await prisma.templateSubmission.findUniqueOrThrow({
    where: { id: ambiguous.submissionId },
  });
  for (const change of [
    { id: "888" },
    { message_send_ttl_seconds: 3600 },
    { message_send_ttl_seconds: undefined },
    { category: "UTILITY" },
    { name: "other" },
    { language: "ta" },
    { parameter_format: "NAMED" },
    { components: [...candidate.components, { type: "FOOTER", text: "Extra" }] },
  ]) {
    globalThis.mockGraph = ({ path }) =>
      path === candidate.id ? Response.json({ ...candidate, ...change }) : undefined;
    const error = change.id || change.name || change.language ? 503 : 409;
    // Exercise the service directly to avoid consuming the per-user HTTP action limit.
    await assert.rejects(resolveUnknown(users.OWNER.id, ambiguous.t.id, 1, "confirm_match"), (e) =>
      error === 503 ? e instanceof GraphFailure : e.status === 409,
    );
    assert.equal((await byId(ambiguous.t.id)).metaId, null);
  }
  globalThis.mockGraph = undefined;
  await api(resolve, staff, { revision: 1, decision: "confirm_match" }, 403);
  await prisma.managedTemplate.update({
    where: { id: ambiguous.t.id },
    data: { body: "Different local content" },
  });
  await assert.rejects(
    resolveUnknown(users.OWNER.id, ambiguous.t.id, 1, "confirm_match"),
    (e) => e.status === 409,
  );
  assert.equal(
    (await prisma.templateSubmission.findUniqueOrThrow({ where: { id: original.id } })).state,
    "SUBMISSION_UNKNOWN",
  );
  assert.equal((await byId(ambiguous.t.id)).metaId, null);
  await prisma.managedTemplate.update({ where: { id: ambiguous.t.id }, data: { body: data.body } });
  await api(resolve, owner, { revision: 1, decision: "confirm_match" }, 204);
  const linked = await byId(ambiguous.t.id);
  assert.equal(linked.category, "UTILITY");
  assert.equal(linked.effectiveCategory, "MARKETING");
  assert.deepEqual(
    (await prisma.templateSubmission.findUniqueOrThrow({ where: { id: original.id } })).snapshot,
    original.snapshot,
  );
  const resolved = await prisma.templateSubmission.findUniqueOrThrow({ where: { id: original.id } });
  assert.equal(resolved.errorCode, original.errorCode);
  assert.deepEqual(resolved.completedAt, original.completedAt);
  assert.equal(
    await prisma.templateAudit.count({
      where: {
        actorId: users.OWNER.id,
        entityId: original.id,
        action: "owner.reclassified.UTILITY.MARKETING",
      },
    }),
    1,
  );
  assert.equal(posts().length, 2);
  check(
    "Owner-only category reclassification, content safeguards, frozen snapshot, audit and no repeat POST",
  );
  assert.equal((await byId(ambiguous.t.id)).metaId, "777");
  const interrupt = await queue("crash");
  await prisma.templateSubmission.update({
    where: { id: interrupt.submissionId },
    data: { state: "POSTING", startedAt: new Date(0) },
  });
  await recoverInterrupted();
  assert.equal((await byId(interrupt.t.id)).workflow, "SUBMISSION_UNKNOWN");
  const reverse = { ...data, name: "reverse", category: "MARKETING" };
  const reverseItem = (await api(path, owner, reverse, 201)).item;
  const { enqueueSubmission } = await import("../src/services/templateSubmission.ts");
  const reverseJob = await enqueueSubmission(users.OWNER.id, reverseItem.id, 1);
  await prisma.templateSubmission.update({
    where: { id: reverseJob.submissionId },
    data: { state: "POSTING", startedAt: new Date(0) },
  });
  await recoverInterrupted();
  external.push({ ...metaPayload(reverse), category: "UTILITY", status: "APPROVED", id: "778" });
  await assert.rejects(
    resolveUnknown(users.ADMIN.id, reverseItem.id, 1, "confirm_match"),
    (e) => e.status === 403,
  );
  await resolveUnknown(users.OWNER.id, reverseItem.id, 1, "confirm_match");
  assert.equal((await byId(reverseItem.id)).effectiveCategory, "UTILITY");
  assert.equal((await byId(reverseItem.id)).category, "MARKETING");
  assert.equal(posts().length, 2);
  check("reverse Marketing to Utility reconciliation on interrupted POST");
  const limited = await queue("throttled");
  const second = createRedis();
  await acquireSlot(second);
  const start = Date.now();
  await acquireSlot();
  assert(Date.now() - start >= 450);
  globalThis.mockGraph = ({ method }) =>
    method === "POST" ? Response.json({ error: { code: 80008 } }, { status: 429 }) : undefined;
  await processSubmission(limited.submissionId);
  assert.equal((await byId(limited.t.id)).workflow, "SUBMISSION_FAILED");
  assert((await second.pttl("templates:graph:{" + config.WA_BUSINESS_ACCOUNT_ID + "}")) > 50000);
  await assert.rejects(acquireSlot(second), GraphFailure);
  const guard = new URL("./guard.mjs", import.meta.url);
  const budget = new URL("../src/whatsapp/templateBudget.ts", import.meta.url);
  const peer = spawnSync(
    process.execPath,
    [
      "--require",
      fileURLToPath(new URL("./no-env.cjs", import.meta.url)),
      "--import",
      "tsx",
      "--import",
      guard.href,
      "--input-type=module",
      "-e",
      `
    import {acquireSlot,closeBudget} from "${budget.href}";
    try {await acquireSlot();process.exitCode=1;}
    catch(e){if(e.message!=="WhatsApp template request failed") throw e;}
    finally {closeBudget();}
  `,
    ],
    { timeout: 15000, stdio: "inherit" },
  );
  assert.equal(peer.status, 0);
  await second.quit();
  globalThis.mockGraph = undefined;
  check("two Redis connections share throttling and Meta cooldown");
  await prisma.managedTemplate.createMany({
    data: Array.from({ length: 43 }, (_, index) => ({
      ...data,
      name: "page_" + String(index).padStart(2, "0"),
      wabaId: config.WA_BUSINESS_ACCOUNT_ID,
      createdById: users.OWNER.id,
    })),
  });
  const pages = [];
  for (const page of [1, 2, 3]) {
    const part = await api(
      path + "?search=page_&status=DRAFT&category=UTILITY&language=en&page=" + page,
      owner,
    );
    assert.equal(part.total, 43);
    assert.equal(part.items.length, page === 3 ? 3 : 20);
    pages.push(...part.items.map((t) => t.id));
  }
  assert.equal(new Set(pages).size, 43);
  await prisma.templateStatusEvent.createMany({
    data: Array.from({ length: 22 }, () => ({
      templateId: item.id,
      wabaId: config.WA_BUSINESS_ACCOUNT_ID,
      source: "manual",
      status: "APPROVED",
    })),
  });
  const page1 = await api(path + "/" + item.id, owner);
  const page2 = await api(path + "/" + item.id + "?page=2", owner);
  assert(page1.more && page1.events.length === 20 && page2.events.length);
  assert(!page1.events.some((a) => page2.events.some((b) => a.id === b.id)));
  await prisma.templateSubmission.createMany({
    data: Array.from({ length: 22 }, (_, n) => ({
      wabaId: config.WA_BUSINESS_ACCOUNT_ID,
      templateId: item.id,
      actorId: users.OWNER.id,
      snapshot: tamil,
      revision: n + 10,
      state: "SUBMISSION_FAILED",
    })),
  });
  const pagesOfHistory = await Promise.all(
    [1, 2].map((page) => api(path + "/" + item.id + "?page=" + page, owner)),
  );
  assert.equal(new Set(pagesOfHistory.flatMap((p) => p.item.submissions.map((s) => s.id))).size, 23);
  assert(pagesOfHistory[0].more && !pagesOfHistory[1].more);
  check("SQL filtering, stable paging across 43 drafts and paged status history");
  check(
    "submission pause, duplicate protection, timeout, owner reconciliation with content comparison, crash recovery, Graph 429",
  );
  // Simulate a management query outage without damaging any table.
  const originalFind = prisma.managedTemplate.findMany;
  prisma.managedTemplate.findMany = () => {
    throw Error("simulated management outage");
  };
  try {
    await api(path, owner, null, 503);
    assert((await api("/templates?refresh=1", staff)).templates.length);
    const conv = await prisma.conversation.findFirst({ where: { contact: { phone: "15550101002" } } });
    const { message } = await api(
      "/conversations/" + conv.id + "/messages",
      staff,
      { kind: "template", name: "lab_reminder", language: "en_US", params: ["X", "Y"] },
      202,
    );
    await until(
      () => prisma.message.count({ where: { id: message.id, status: "SENT" } }),
      "independent messaging",
    );
  } finally {
    prisma.managedTemplate.findMany = originalFind;
  }
  config.TEMPLATE_MANAGEMENT_ENABLED = false;
  await api(path, owner, null, 404);
  assert(!(await login("OWNER")).user.templateManagement);
  check("management outage, independent template send, feature-disabled rollback");
  await api("/users/" + users.ADMIN.id, owner, null, 204, "DELETE");
  assert(await prisma.templateAudit.count({ where: { actorId: users.ADMIN.id } }));
  assert(await prisma.templateSubmission.count({ where: { actorId: users.ADMIN.id } }));
  check("audit and submission attribution survive admin removal");
}
