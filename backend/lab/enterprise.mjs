import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { api, check, password, until, url } from "./setup.mjs";
import { graphCalls } from "./guard.mjs";
import { prisma } from "../src/lib/prisma.ts";
import { createSession, signAccessToken } from "../src/auth/tokens.ts";

const { io } = createRequire(new URL("../../app/package.json", import.meta.url))("socket.io-client");

async function signedWebhook(payload) {
  const body = JSON.stringify(payload);
  const sig = "sha256=" + createHmac("sha256", process.env.WA_APP_SECRET).update(body).digest("hex");
  const r = await fetch(url + "/api/webhooks/whatsapp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hub-signature-256": sig },
    body,
  });
  assert.equal(r.status, 200);
}

async function sessionFor(user) {
  const refreshToken = await createSession(user.id, "enterprise-lab", "127.0.0.1");
  return { accessToken: signAccessToken(user), refreshToken };
}

export async function enterprise({ owner }) {
  // 1. Configure 3 active WhatsApp lines (Line A = primary, Line B = same WABA, Line C = separate WABA)
  const existingLines = (await api("/wa-lines", owner)).lines;
  const lineA = existingLines.find((l) => l.phoneNumberId === process.env.WA_PHONE_NUMBER_ID);
  assert(lineA, "Primary line A must exist");
  await api("/wa-lines/" + lineA.id, owner, { label: "Line A", department: "Qatar Ops", wabaId: process.env.WA_BUSINESS_ACCOUNT_ID }, 200, "PATCH");

  const lineB = (
    await api(
      "/wa-lines",
      owner,
      {
        phoneNumberId: "900000000012",
        wabaId: process.env.WA_BUSINESS_ACCOUNT_ID, // Same WABA as Line A
        displayPhone: "+15550100002",
        label: "Line B",
        department: "Kuwait Ops",
        isActive: true,
      },
      201,
    )
  ).line;

  const lineC = (
    await api(
      "/wa-lines",
      owner,
      {
        phoneNumberId: "900000000013",
        wabaId: "900000000099", // Separate WABA
        displayPhone: "+15550100003",
        label: "Line C",
        department: "Support",
        isActive: true,
      },
      201,
    )
  ).line;

  // 2. Prevent 4th active WhatsApp number (sequential + concurrent activation attempt)
  await api(
    "/wa-lines",
    owner,
    { phoneNumberId: "900000000014", displayPhone: "+15550100004", label: "Line D", isActive: true },
    400,
  );
  // Creating a disabled 4th line is allowed, but activating it while 3 are active must fail
  const lineD = (
    await api(
      "/wa-lines",
      owner,
      { phoneNumberId: "900000000014", displayPhone: "+15550100004", label: "Line D", isActive: false },
      201,
    )
  ).line;
  await api("/wa-lines/" + lineD.id, owner, { isActive: true }, 400, "PATCH");
  // Disable Line C temporarily and verify concurrent activation of C & D allows only ONE to succeed
  await api("/wa-lines/" + lineC.id, owner, { isActive: false }, 200, "PATCH");
  const [resC, resD] = await Promise.all([
    fetch(url + "/api/wa-lines/" + lineC.id, {
      method: "PATCH",
      headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: true }),
    }),
    fetch(url + "/api/wa-lines/" + lineD.id, {
      method: "PATCH",
      headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: true }),
    }),
  ]);
  const statuses = [resC.status, resD.status].sort();
  assert.deepEqual(statuses, [200, 400], "Concurrent activation must enforce max 3 active lines");
  // Restore Line C active and Line D disabled
  if (resD.status === 200) {
    await api("/wa-lines/" + lineD.id, owner, { isActive: false }, 200, "PATCH");
    await api("/wa-lines/" + lineC.id, owner, { isActive: true }, 200, "PATCH");
  }
  check("Enterprise 40 Plus: 3 active WhatsApp lines configured, 4th active & concurrent activation blocked");

  // 3. Departments & Projects (org-defined, non-hardcoded)
  const deptOps = (await api("/departments", owner, { name: "Foreign Operations", kind: "DEPARTMENT" }, 201)).department;
  const projQatar = (await api("/departments", owner, { name: "Qatar Project", kind: "PROJECT" }, 201)).department;

  // 4. Create Enterprise test personas
  const createPersona = async (email, name, role, waPhoneLineIds, departmentIds = []) =>
    (
      await api(
        "/users",
        owner,
        { email, name, password, role, waPhoneLineIds, departmentIds },
        201,
      )
    ).user;

  const owner2User = await createPersona("ent-owner2@synthetic.test", "Second Owner", "OWNER", undefined);
  const adminLimitedUser = await createPersona(
    "ent-admin-a@synthetic.test",
    "Limited Admin A",
    "ADMIN",
    [lineA.id],
    [deptOps.id],
  );
  const empAUser = await createPersona(
    "ent-emp-a@synthetic.test",
    "Employee A",
    "STAFF",
    [lineA.id],
    [deptOps.id, projQatar.id], // Multi-assigned employee!
  );
  const empBUser = await createPersona("ent-emp-b@synthetic.test", "Employee B", "STAFF", [lineB.id]);
  const empACUser = await createPersona("ent-emp-ac@synthetic.test", "Employee AC", "STAFF", [lineA.id, lineC.id]);
  const empNoneUser = await createPersona("ent-emp-none@synthetic.test", "Employee None", "STAFF", []);
  const empDisableUser = await createPersona("ent-emp-dis@synthetic.test", "Employee Disable", "STAFF", [lineA.id]);
  const empOffboardUser = await createPersona("ent-emp-off@synthetic.test", "Employee Offboard", "STAFF", [lineB.id]);

  const owner2Tok = (await sessionFor(owner2User)).accessToken;
  const adminATok = (await sessionFor(adminLimitedUser)).accessToken;
  const empATok = (await sessionFor(empAUser)).accessToken;
  const empBTok = (await sessionFor(empBUser)).accessToken;
  const empACTok = (await sessionFor(empACUser)).accessToken;
  const empNoneTok = (await sessionFor(empNoneUser)).accessToken;
  const empDisSession = await sessionFor(empDisableUser);
  const empOffSession = await sessionFor(empOffboardUser);

  // Verify limited admin cannot access Line B, cannot elevate self, and cannot assign Line B
  await api("/conversations?phoneNumberId=" + lineB.phoneNumberId, adminATok, null, 403);
  await api("/users/" + adminLimitedUser.id, adminATok, { role: "OWNER" }, 400, "PATCH");
  await api("/users/" + empAUser.id, adminATok, { waPhoneLineIds: [lineB.id] }, 403, "PATCH");

  // Verify Employee None has zero lines and gets empty inbox / 403 on line access
  assert.equal((await api("/wa-lines/mine", empNoneTok)).lines.length, 0);
  assert.equal((await api("/conversations", empNoneTok)).conversations.length, 0);
  await api("/conversations?phoneNumberId=" + lineA.phoneNumberId, empNoneTok, null, 403);
  await api("/contacts/start", empNoneTok, { phone: "+15550199111", name: "Blocked" }, 403);

  // Verify multi-assigned employee is counted ONCE in seat usage
  const teamBefore = await api("/users", owner);
  assert.equal(
    teamBefore.users.filter((u) => u.id === empAUser.id).length,
    1,
    "Multi-assigned employee must not be double-counted",
  );
  assert.equal(teamBefore.summary.totalSeats, teamBefore.packageLimits.usedSeats);
  check("Enterprise 40 Plus: strict personas, limited Admin, no-access employee, multi-assignment seat accounting");

  // 5. Same external customer phone across all 3 business numbers + unknown number quarantine
  const customerPhone = "15550199999";
  const nowSec = String(Math.floor(Date.now() / 1000));

  // Connect Socket.IO for Employee A (Line A) and Employee B (Line B) to verify zero cross-number leakage
  const eventsA = [];
  const eventsB = [];
  const sockA = io(url, { path: "/api/socket.io", auth: { token: empATok }, transports: ["websocket"] });
  const sockB = io(url, { path: "/api/socket.io", auth: { token: empBTok }, transports: ["websocket"] });
  await Promise.all([
    new Promise((ok) => sockA.once("connect", ok)),
    new Promise((ok) => sockB.once("connect", ok)),
  ]);
  sockA.on("message:new", (m) => eventsA.push(m));
  sockB.on("message:new", (m) => eventsB.push(m));

  // Inbound on Line A, Line B, Line C + Unknown Line (quarantined)
  for (const [tag, pid, waba] of [
    ["A", lineA.phoneNumberId, lineA.wabaId],
    ["B", lineB.phoneNumberId, lineB.wabaId],
    ["C", lineC.phoneNumberId, lineC.wabaId],
    ["UNKNOWN", "999999999999", "900000000001"],
  ]) {
    await signedWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          id: waba,
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: pid },
                contacts: [{ wa_id: customerPhone, profile: { name: "Shared Customer" } }],
                messages: [
                  { from: customerPhone, id: "wamid.ent.in." + tag, timestamp: nowSec, type: "text", text: { body: "Hello line " + tag } },
                ],
              },
            },
          ],
        },
      ],
    });
  }

  // Wait for all 3 valid conversations to be created
  const convA = await until(
    async () =>
      (await api("/conversations?phoneNumberId=" + lineA.phoneNumberId, empATok)).conversations.find(
        (c) => c.contact.phone === customerPhone,
      ),
    "Line A conversation",
  );
  const convB = await until(
    async () =>
      (await api("/conversations?phoneNumberId=" + lineB.phoneNumberId, empBTok)).conversations.find(
        (c) => c.contact.phone === customerPhone,
      ),
    "Line B conversation",
  );
  const convC = await until(
    async () =>
      (await api("/conversations?phoneNumberId=" + lineC.phoneNumberId, empACTok)).conversations.find(
        (c) => c.contact.phone === customerPhone,
      ),
    "Line C conversation",
  );
  assert.notEqual(convA.id, convB.id);
  assert.notEqual(convB.id, convC.id);

  // Confirm unknown phone_number_id was safely quarantined
  const unknownConv = await prisma.conversation.findFirst({ where: { waPhoneNumberId: "999999999999" } });
  assert.equal(unknownConv, null, "Unknown business phone_number_id must be quarantined");

  // Confirm Socket.IO isolation: Employee A only got Line A, Employee B only got Line B
  await until(() => eventsA.some((m) => m.body === "Hello line A"), "Socket A event");
  await until(() => eventsB.some((m) => m.body === "Hello line B"), "Socket B event");
  assert(!eventsA.some((m) => m.body === "Hello line B" || m.body === "Hello line C"), "Employee A must not receive Line B/C socket events");
  assert(!eventsB.some((m) => m.body === "Hello line A" || m.body === "Hello line C"), "Employee B must not receive Line A/C socket events");
  sockA.disconnect();
  sockB.disconnect();

  // Confirm cross-number conversation & message access is strictly denied
  await api("/conversations/" + convB.id + "/messages", empATok, null, 404);
  await api("/conversations/" + convA.id + "/messages", empBTok, null, 404);
  await api("/conversations/" + convB.id + "/messages", adminATok, null, 404);

  // Confirm Employee AC can switch cleanly between Line A and Line C with line-specific unread counts & search
  const acLines = (await api("/wa-lines/mine", empACTok)).lines;
  assert.equal(acLines.length, 2);
  assert(acLines.find((l) => l.phoneNumberId === lineA.phoneNumberId).unreadCount >= 1);
  assert(acLines.find((l) => l.phoneNumberId === lineC.phoneNumberId).unreadCount >= 1);
  const searchA = (await api("/conversations?phoneNumberId=" + lineA.phoneNumberId + "&search=Shared", empACTok)).conversations;
  const searchC = (await api("/conversations?phoneNumberId=" + lineC.phoneNumberId + "&search=Shared", empACTok)).conversations;
  assert.equal(searchA[0].id, convA.id);
  assert.equal(searchC[0].id, convC.id);
  check("Enterprise 40 Plus: 3 independent inboxes for same customer, quarantine, number switching, search, unread, Socket.IO isolation");

  // 6. Outgoing direct message routing uses exact phoneNumberId (Line B & Line C, NOT Line A)
  const callsBefore = graphCalls.length;
  await api("/conversations/" + convB.id + "/messages", empBTok, { kind: "text", body: "Reply from Line B" }, 202);
  await api("/conversations/" + convC.id + "/messages", empACTok, { kind: "text", body: "Reply from Line C" }, 202);
  await until(
    () =>
      graphCalls.slice(callsBefore).some((c) => c.path === lineB.phoneNumberId + "/messages") &&
      graphCalls.slice(callsBefore).some((c) => c.path === lineC.phoneNumberId + "/messages"),
    "Routed outbound Graph calls for Line B and Line C",
  );
  // Template isolation: Line A and Line B share WABA 1 (see templates); Line C is WABA 2 (does NOT see WABA 1 templates)
  const tplA = (await api("/templates?phoneNumberId=" + lineA.phoneNumberId, empACTok)).templates;
  const tplB = (await api("/templates?phoneNumberId=" + lineB.phoneNumberId, empBTok)).templates;
  const tplC = (await api("/templates?phoneNumberId=" + lineC.phoneNumberId, empACTok)).templates;
  assert(tplA.length >= 1 && tplB.length >= 1, "Same-WABA lines share approved templates");
  assert.equal(tplC.length, 0, "Unrelated WABA line must not see other WABA templates");
  check("Enterprise 40 Plus: exact outbound message routing per line & WABA template isolation");

  // 7. Communities (GroupFolder), Groups, GroupAccess, Broadcasts, and Owner Visibility
  const commA = (
    await api("/groups/folders", owner, { name: "Qatar Recruitment", waPhoneNumberId: lineA.phoneNumberId }, 201)
  ).folder;
  const commB = (
    await api("/groups/folders", owner, { name: "Kuwait Recruitment", waPhoneNumberId: lineB.phoneNumberId }, 201)
  ).folder;

  // Offboarded employee creates a group on Line B and sends a message & broadcast before offboarding
  const groupOff = (
    await api(
      "/groups",
      empOffSession.accessToken,
      { name: "Offboarded Staff Group", waPhoneNumberId: lineB.phoneNumberId, departmentId: projQatar.id },
      201,
    )
  ).group;
  await api("/groups/" + groupOff.id + "/members", empOffSession.accessToken, {
    contacts: [{ phone: "+" + customerPhone, name: "Shared Customer" }],
  });
  const bcCallsBefore = graphCalls.length;
  const bcOff = (
    await api(
      "/groups/" + groupOff.id + "/broadcasts",
      empOffSession.accessToken,
      { kind: "template", name: "lab_reminder", language: "en_US", params: ["{{name}}", "REF-B"] },
      202,
    )
  ).broadcast;
  assert.equal(bcOff.waPhoneNumberId, lineB.phoneNumberId, "Broadcast must persist exact waPhoneNumberId");
  await until(
    () =>
      graphCalls
        .slice(bcCallsBefore)
        .some((c) => c.path === lineB.phoneNumberId + "/messages" && c.payload?.type === "template"),
    "Line B broadcast routed to Line B",
  );

  // Prevent moving Line B group into Line A Community
  await api("/groups/" + groupOff.id, owner, { folderId: commA.id }, 400, "PATCH");
  // Moving Line B group into Line B Community succeeds
  await api("/groups/" + groupOff.id, owner, { folderId: commB.id }, 200, "PATCH");

  // Employee group restrictions: Employee B has Line B access, but NOT access to groupOff until explicitly assigned
  await api("/groups/" + groupOff.id, empBTok, null, 404);
  // Owner sees ALL groups across all numbers with creator, line, department, member count, community
  const ownerGroups = (await api("/groups", owner2Tok)).groups;
  const foundGroupOff = ownerGroups.find((g) => g.id === groupOff.id);
  assert(foundGroupOff, "Owner must see employee-created groups across all lines");
  assert.equal(foundGroupOff.createdBy.id, empOffboardUser.id);
  assert.equal(foundGroupOff.waPhoneNumberId, lineB.phoneNumberId);
  assert.equal(foundGroupOff.folderId, commB.id);
  assert.equal(foundGroupOff.departmentId, projQatar.id);
  // Owner explicitly assigns Employee B to groupOff -> now Employee B can access it
  await api("/groups/" + groupOff.id, owner, { assignedUserIds: [empBUser.id] }, 200, "PATCH");
  assert.equal((await api("/groups/" + groupOff.id, empBTok)).group.id, groupOff.id);
  check("Enterprise 40 Plus: Communities, cross-line move guard, GroupAccess restrictions, Owner visibility, line-scoped broadcast");

  // 8. Disabling vs Offboarding + Enterprise 40 Plus 40-seat limit & concurrent boundary test
  // Disable empDisableUser: session revoked, login blocked, seat RETAINED
  await api("/users/" + empDisableUser.id, owner, { isActive: false }, 200, "PATCH");
  await api("/auth/login", null, { email: "ent-emp-dis@synthetic.test", password }, 401);
  await api("/auth/refresh", null, { refreshToken: empDisSession.refreshToken }, 401);

  // Fill up to 39 seats
  const currentSeats = (await api("/users", owner)).packageLimits.usedSeats;
  const neededFor39 = 39 - currentSeats;
  assert(neededFor39 > 0, "Expected < 39 seats before fill test");
  const fillerIds = [];
  for (let i = 0; i < neededFor39; i++) {
    const u = await createPersona(`seat-fill-${i}@synthetic.test`, `Seat Fill ${i}`, "STAFF", [lineA.id]);
    fillerIds.push(u.id);
  }
  assert.equal((await api("/users", owner)).packageLimits.usedSeats, 39);

  // Concurrent attempt to create accounts #40 and #41 simultaneously -> exactly 1 succeeds (201), 1 blocked (400)
  const [c40, c41] = await Promise.all([
    fetch(url + "/api/users", {
      method: "POST",
      headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "seat-40a@synthetic.test", name: "Seat 40A", password, role: "STAFF", waPhoneLineIds: [lineA.id] }),
    }),
    fetch(url + "/api/users", {
      method: "POST",
      headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "seat-40b@synthetic.test", name: "Seat 40B", password, role: "STAFF", waPhoneLineIds: [lineA.id] }),
    }),
  ]);
  const cStatuses = [c40.status, c41.status].sort();
  assert.deepEqual(cStatuses, [201, 400], "Concurrent creation at 39 seats must allow 40th and block 41st");
  const rejectedBody = await (c40.status === 400 ? c40 : c41).json();
  assert(rejectedBody.error.includes("Enterprise 40 Plus") && rejectedBody.error.includes("40"));

  // Confirm 40 seats (including disabled empDisableUser!) STILL blocks #41
  assert.equal((await api("/users", owner)).packageLimits.usedSeats, 40);
  await api("/users", owner, { email: "seat-41@synthetic.test", name: "Seat 41", password, role: "STAFF" }, 400);

  // Seed a synthetic AuditLog row for empOffboardUser before offboarding to verify audit attribution survives
  await prisma.auditLog.create({
    data: { userId: empOffboardUser.id, action: "synthetic.pre_offboard", entityType: "group", entityId: groupOff.id },
  });

  // Offboard empOffboardUser -> releases 1 seat (39 used), blocks old login/refresh, PRESERVES ALL HISTORY!
  await api("/users/" + empOffboardUser.id, owner, null, 204, "DELETE");
  await api("/auth/login", null, { email: "ent-emp-off@synthetic.test", password }, 401);
  await api("/auth/refresh", null, { refreshToken: empOffSession.refreshToken }, 401);
  assert.equal((await api("/users", owner)).packageLimits.usedSeats, 39);

  // Replacement account #40 is now ALLOWED
  const replacement = await createPersona("seat-replacement@synthetic.test", "Replacement Staff", "STAFF", [lineB.id]);
  assert(replacement.id);
  assert.equal((await api("/users", owner)).packageLimits.usedSeats, 40);

  // Verify ALL historical records of offboarded employee are preserved!
  const preservedGroup = await prisma.group.findUnique({ where: { id: groupOff.id } });
  const preservedBc = await prisma.broadcast.findUnique({ where: { id: bcOff.id } });
  const preservedMsgs = await prisma.message.count({ where: { sentById: empOffboardUser.id } });
  const preservedAudits = await prisma.auditLog.count({ where: { userId: empOffboardUser.id } });
  assert(preservedGroup && preservedGroup.createdById === empOffboardUser.id, "Offboarded employee group & creator preserved");
  assert(preservedBc && preservedBc.createdById === empOffboardUser.id, "Offboarded employee broadcast preserved");
  assert(preservedMsgs > 0, "Offboarded employee message attribution preserved");
  assert(preservedAudits > 0, "Offboarded employee audit attribution preserved");

  // Prevent disabling/demoting/offboarding the last active Owner
  // First offboard owner2 so only 1 active Owner remains (or check with 2 -> offboard owner2 -> block last)
  await api("/users/" + owner2User.id, owner, null, 204, "DELETE");
  // Now check if only 1 active Owner remains (note management.mjs may have created owner2@synthetic.test)
  const activeOwners = await prisma.user.findMany({ where: { role: "OWNER", isActive: true, offboardedAt: null } });
  for (const extra of activeOwners) {
    if (extra.email !== "owner@synthetic.test") {
      await api("/users/" + extra.id, owner, null, 204, "DELETE");
    }
  }
  const soleOwner = await prisma.user.findFirstOrThrow({ where: { role: "OWNER", isActive: true, offboardedAt: null } });
  await api("/users/" + soleOwner.id, owner, { isActive: false }, 400, "PATCH");
  await api("/users/" + soleOwner.id, owner, null, 400, "DELETE");
  check("Enterprise 40 Plus: 40-seat limit, concurrent 40/41 enforcement, disabled retains seat, offboarding releases seat & preserves full history, last-Owner protection");
}
