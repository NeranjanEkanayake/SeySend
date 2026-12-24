import { cleanEnv, assertClean, trackChild } from "./guard.mjs";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, cpSync, readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import ts from "typescript";
import bcrypt from "bcryptjs";
import { prisma } from "../src/lib/prisma.ts";

const root = process.env.LAB_ROOT;
export const url = process.env.PUBLIC_API_URL;
export const password = randomBytes(24).toString("base64url") + "A2";
export const users = {};
export const check = (name) => console.log("PASS " + name);
export async function until(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await wait(100);
  }
  throw Error("Timed out: " + label);
}
export function fail(e) {
  console.error(
    e.name,
    e.code ?? "",
    e.message.startsWith("Timed out:") ? e.message : "",
    e.stack
      .split("\n")
      .filter((x) => x.includes("at ") && !x.includes("http"))
      .slice(0, 6),
  );
  process.exit(1);
}
export async function ready(child) {
  let first = true;
  await until(
    () => {
      if (child && child.exitCode !== null) throw Error("Prior server exited during startup");
      return fetch(url + "/api/health")
        .then((r) => r.ok)
        .catch((e) => {
          if (first) console.log("Waiting for loopback server", e.cause?.code ?? e.name);
          first = false;
          return false;
        });
    },
    "server startup",
    60000,
  );
}
export async function api(path, token, body, status = 200, method) {
  const r = await fetch(url + "/api" + path, {
    method: method ?? (body ? "POST" : "GET"),
    headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status !== status) {
    console.error(path.split("?")[0], "expected", status, "actual", r.status);
    throw Error("Unexpected response");
  }
  if (r.status === 204) return;
  if (r.headers.get("content-type")?.includes("spreadsheet")) return r.arrayBuffer();
  return r.json();
}
export const login = (role) =>
  api("/auth/login", null, { email: role.toLowerCase() + "@synthetic.test", password });

function command(file, args) {
  try {
    return execFileSync(file, args, { encoding: "utf8", stdio: "pipe", env: cleanEnv });
  } catch (e) {
    console.error("Lab command failed:", args[1], String(e.stderr).match(/P\d{4}/)?.[0] ?? e.status);
    throw Error("Local setup failed");
  }
}
const cli = (...args) =>
  command(process.execPath, [
    "--require",
    join(root, "no-env.cjs"),
    resolve(root, "../node_modules/prisma/build/index.js"),
    ...args,
  ]);
function hasGitObject(spec) {
  try {
    execFileSync("git", ["cat-file", "-e", spec], { stdio: "ignore", env: cleanEnv });
    return true;
  } catch {
    return false;
  }
}
const hasLegacyCommit = hasGitObject("68b0710^{commit}");
const oldFile = (path) => command("git", ["show", "68b0710:backend/" + path]);
function derivePreTemplateSchema() {
  // Exact pre-template-management (5 historical migrations) schema for backward-compatibility checks.
  return `generator client {
  provider = "prisma-client-js"
  output = "./prior-client"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum Role {
  OWNER
  ADMIN
  STAFF
}
enum MessageDirection {
  INBOUND
  OUTBOUND
}
enum MessageType {
  TEXT
  IMAGE
  AUDIO
  VIDEO
  DOCUMENT
  STICKER
  LOCATION
  TEMPLATE
  UNSUPPORTED
}
enum MessageStatus {
  QUEUED
  SENT
  DELIVERED
  READ
  FAILED
  SKIPPED
  RECEIVED
}
enum BroadcastStatus {
  QUEUED
  PROCESSING
  COMPLETED
  FAILED
}

model User {
  id           String    @id @default(cuid())
  email        String    @unique
  name         String
  passwordHash String
  role         Role      @default(STAFF)
  isActive     Boolean   @default(true)
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
  lastLoginAt  DateTime?
  sessions         Session[]
  groups           Group[]       @relation("GroupCreator")
  groupFolders     GroupFolder[] @relation("GroupFolderCreator")
  messages         Message[]     @relation("MessageSender")
  broadcasts       Broadcast[]
  addedMembers     GroupMember[]
  contactsCreated  Contact[]     @relation("ContactCreator")
  auditLogs        AuditLog[]
  waAccess         UserWaAccess[]
}

model GroupFolder {
  id          String   @id @default(cuid())
  name        String
  createdById String
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  createdBy User    @relation("GroupFolderCreator", fields: [createdById], references: [id])
  groups    Group[]
  @@index([createdById])
}

model WaPhoneLine {
  id            String   @id @default(cuid())
  phoneNumberId String   @unique
  displayPhone  String
  label         String?
  isActive      Boolean  @default(true)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  users UserWaAccess[]
}

model UserWaAccess {
  userId        String
  waPhoneLineId String
  createdAt     DateTime @default(now())
  user User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  line WaPhoneLine @relation(fields: [waPhoneLineId], references: [id], onDelete: Cascade)
  @@id([userId, waPhoneLineId])
  @@index([waPhoneLineId])
}

model Session {
  id               String    @id @default(cuid())
  userId           String
  refreshTokenHash String    @unique
  expiresAt        DateTime
  revokedAt        DateTime?
  userAgent        String?
  ip               String?
  createdAt        DateTime  @default(now())
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
}

model Contact {
  id            String    @id @default(cuid())
  phone         String    @unique
  name          String?
  waProfileName String?
  createdById   String?
  optedOutAt    DateTime?
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt
  createdBy     User?          @relation("ContactCreator", fields: [createdById], references: [id], onDelete: SetNull)
  memberships   GroupMember[]
  conversations Conversation[]
  @@index([createdById])
  @@index([name])
}

model Group {
  id          String    @id @default(cuid())
  name        String
  description String?
  createdById String
  folderId    String?
  archivedAt  DateTime?
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt
  createdBy  User          @relation("GroupCreator", fields: [createdById], references: [id])
  folder     GroupFolder?  @relation(fields: [folderId], references: [id], onDelete: SetNull)
  members    GroupMember[]
  broadcasts Broadcast[]
  messages   Message[]
  @@index([createdById])
  @@index([folderId])
}

model GroupMember {
  groupId    String
  contactId  String
  addedById  String?
  addedAt    DateTime  @default(now())
  archivedAt DateTime?
  group   Group   @relation(fields: [groupId], references: [id], onDelete: Cascade)
  contact Contact @relation(fields: [contactId], references: [id], onDelete: Cascade)
  addedBy User?   @relation(fields: [addedById], references: [id], onDelete: SetNull)
  @@id([groupId, contactId])
  @@index([contactId])
  @@index([groupId, archivedAt])
}

model Conversation {
  id              String    @id @default(cuid())
  contactId       String
  waPhoneNumberId String
  lastMessageAt   DateTime?
  lastInboundAt   DateTime?
  unreadCount     Int       @default(0)
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt
  contact  Contact   @relation(fields: [contactId], references: [id], onDelete: Cascade)
  messages Message[]
  @@unique([contactId, waPhoneNumberId])
  @@index([lastMessageAt])
}

model Message {
  id               String           @id @default(cuid())
  conversationId   String
  direction        MessageDirection
  type             MessageType
  body             String?
  mediaKey         String?
  mediaMime        String?
  mediaFilename    String?
  mediaSize        Int?
  waMediaId        String?
  templateName     String?
  templateLanguage String?
  templateParams   Json?
  waMessageId      String?          @unique
  status           MessageStatus
  errorCode        String?
  errorMessage     String?
  sentById         String?
  broadcastId      String?
  groupId          String?
  createdAt        DateTime         @default(now())
  updatedAt        DateTime         @updatedAt
  conversation Conversation @relation(fields: [conversationId], references: [id], onDelete: Cascade)
  sentBy       User?        @relation("MessageSender", fields: [sentById], references: [id], onDelete: SetNull)
  broadcast    Broadcast?   @relation(fields: [broadcastId], references: [id], onDelete: SetNull)
  group        Group?       @relation(fields: [groupId], references: [id], onDelete: SetNull)
  @@index([conversationId, createdAt])
  @@index([broadcastId])
}

model Broadcast {
  id               String          @id @default(cuid())
  groupId          String
  createdById      String
  type             MessageType
  body             String?
  mediaKey         String?
  mediaMime        String?
  mediaFilename    String?
  mediaSize        Int?
  waMediaId        String?
  templateName     String?
  templateLanguage String?
  templateParams   Json?
  status           BroadcastStatus @default(QUEUED)
  totalRecipients  Int             @default(0)
  sentCount        Int             @default(0)
  failedCount      Int             @default(0)
  skippedCount     Int             @default(0)
  createdAt        DateTime        @default(now())
  completedAt      DateTime?
  group     Group     @relation(fields: [groupId], references: [id], onDelete: Cascade)
  createdBy User      @relation(fields: [createdById], references: [id])
  messages  Message[]
  @@index([groupId, createdAt])
}

model AuditLog {
  id         String   @id @default(cuid())
  userId     String?
  action     String
  entityType String?
  entityId   String?
  meta       Json?
  ip         String?
  createdAt  DateTime @default(now())
  user User? @relation(fields: [userId], references: [id], onDelete: SetNull)
  @@index([createdAt])
  @@index([userId])
}
`;
}
const snapshot = () => prisma.$transaction([prisma.message.findMany(), prisma.broadcast.findMany()]);
export async function setup(legacy = true) {
  assertClean();
  assert.equal(resolve(prisma._engineConfig.dirname), resolve("lab-client"));
  assert(legacy ? process.env.LAB_MODE === "test" : ["demo", "ui"].includes(process.env.LAB_MODE));
  assert.equal(process.cwd().split(/[\\/]/).at(-1).startsWith("seysend-tm-68b0710-"), true);
  const [db] = await prisma.$queryRawUnsafe("SELECT current_database() as name");
  assert.equal(db.name, "seysend_synthetic");
  if (legacy) {
    mkdirSync("legacy", { recursive: true });
    const schema = hasLegacyCommit
      ? oldFile("prisma/schema.prisma").replace(
          'provider = "prisma-client-js"',
          'provider = "prisma-client-js"\n  output = "./prior-client"',
        )
      : derivePreTemplateSchema();
    writeFileSync("legacy/schema.prisma", schema);
    cpSync("prisma/migrations", "legacy/migrations", {
      recursive: true,
      filter: (path) => !/20261222090000|20261222100000|20261222110000|20261224090000/.test(path),
    });
    cli("migrate", "deploy", "--schema=legacy/schema.prisma");
    cli("generate", "--schema=legacy/schema.prisma");
    if (hasLegacyCommit) {
      const src = command("git", [
        "ls-tree",
        "--full-tree",
        "-r",
        "--name-only",
        "68b0710",
        "--",
        ":(top)backend/src",
      ]);
      const paths = src.split(/\r?\n/).filter((x) => x.endsWith(".ts"));
      assert(paths.length > 20);
      for (const path of paths) {
        const relative = path.slice(path.indexOf("src/"));
        const file = join("legacy", relative.replace(/\.ts$/, ".js"));
        mkdirSync(dirname(file), { recursive: true });
        const js = ts.transpileModule(oldFile(relative), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText;
        writeFileSync(
          file,
          js.replaceAll(
            '"@prisma/client"',
            JSON.stringify(pathToFileURL(resolve("legacy/prior-client/index.js")).href),
          ),
        );
      }
    }
  } else cli("migrate", "deploy", "--schema=prisma/schema.prisma");
  const seedDb = legacy
    ? new (await import(pathToFileURL(resolve("legacy/prior-client/index.js")).href)).PrismaClient()
    : prisma;
  let group, conversation, before;
  try {
    const primaryLine = await seedDb.waPhoneLine.upsert({
      where: { phoneNumberId: process.env.WA_PHONE_NUMBER_ID },
      create: {
        phoneNumberId: process.env.WA_PHONE_NUMBER_ID,
        displayPhone: "+15550100001",
        label: "Primary Lab Line",
        isActive: true,
      },
      update: { isActive: true },
    });
    for (const role of ["OWNER", "ADMIN", "STAFF"])
      users[role] = await seedDb.user.create({
        data: {
          name: "Lab " + role,
          role,
          email: role.toLowerCase() + "@synthetic.test",
          passwordHash: await bcrypt.hash(password, 10),
        },
      });
    // Explicit line assignment for baseline lab ADMIN and STAFF users (strict Enterprise permissions).
    for (const role of ["ADMIN", "STAFF"]) {
      await seedDb.userWaAccess.create({
        data: { userId: users[role].id, waPhoneLineId: primaryLine.id },
      });
    }
    if (!legacy) return;
    const createdById = users.OWNER.id;
    group = await seedDb.group.create({ data: { name: "Historical", createdById } });
    const contact = await seedDb.contact.create({ data: { phone: "15550101001", createdById } });
    conversation = await seedDb.conversation.create({
      data: {
        contactId: contact.id,
        waPhoneNumberId: process.env.WA_PHONE_NUMBER_ID,
        lastMessageAt: new Date(),
      },
    });
    const fields = {
      type: "TEMPLATE",
      body: "[Template: history]",
      templateName: "history",
      templateLanguage: "ta",
      templateParams: ["First", "Second"],
      groupId: group.id,
    };
    const b = await seedDb.broadcast.create({
      data: { ...fields, createdById, status: "COMPLETED", totalRecipients: 1, sentCount: 1 },
    });
    await seedDb.message.create({
      data: {
        ...fields,
        conversationId: conversation.id,
        broadcastId: b.id,
        sentById: createdById,
        direction: "OUTBOUND",
        status: "READ",
      },
    });
    before = await seedDb.$transaction([seedDb.message.findMany(), seedDb.broadcast.findMany()]);
  } finally {
    if (legacy) await seedDb.$disconnect();
  }
  const sql = [
    "20261222090000_template_management",
    "20261222100000_template_sync_hint",
    "20261222110000_template_content",
    "20261224090000_enterprise_40_plus",
  ]
    .map((dir) => readFileSync("prisma/migrations/" + dir + "/migration.sql", "utf8"))
    .join("\n");
  assert(!/\b(DROP|TRUNCATE|DELETE FROM|ALTER COLUMN|INSERT INTO)\b/i.test(sql));
  cli("migrate", "deploy", "--schema=prisma/schema.prisma");
  // Ignore the newly backfilled Broadcast.waPhoneNumberId column when comparing historical rows
  const afterMig = await snapshot();
  assert.deepEqual(afterMig[0], before[0]);
  assert.deepEqual(
    afterMig[1].map(({ waPhoneNumberId: _w, ...rest }) => rest),
    before[1],
  );
  // Confirm safe deterministic backfill populated legacy broadcast's waPhoneNumberId from its messages
  assert.equal(afterMig[1][0].waPhoneNumberId, process.env.WA_PHONE_NUMBER_ID);
  check("five previous migrations, four additive migrations, exact Message and Broadcast snapshots + safe backfill");
  if (hasLegacyCommit) {
    const prior = spawn(
      process.execPath,
      [
        "--require",
        join(root, "no-env.cjs"),
        "--import",
        pathToFileURL(join(root, "guard.mjs")).href,
        "legacy/src/server.js",
      ],
      { stdio: ["ignore", "ignore", "pipe"], env: cleanEnv },
    );
    trackChild(prior);
    prior.stderr.on("data", (data) =>
      console.error(
        "Legacy API",
        String(data)
          .split("\n")
          .map((l) =>
            l
              .match(
                /ERR_[A-Z_]+|EADDRINUSE|Invalid environment configuration|[\w-]+\.m?js:\d+|[a-zA-Z]*Error\b|LAB_ROOT|Lab blocked|ENOENT/g,
              )
              ?.join(" "),
          )
          .filter(Boolean)
          .slice(0, 4),
      ),
    );
    prior.on("exit", (code) => console.log("Legacy API exit", code));
    try {
      await ready(prior);
      const { accessToken } = await login("OWNER");
      assert.equal((await api("/templates", accessToken)).templates.length, 1);
      assert.equal(
        (await api("/conversations/" + conversation.id + "/messages", accessToken)).messages.length,
        1,
      );
      check("68b0710 API and prior Prisma client read templates and history after migration");
    } finally {
      if (prior.exitCode === null)
        await new Promise((resolve) => {
          prior.once("exit", resolve);
          prior.kill();
        });
    }
  } else {
    const { PrismaClient: PriorPrismaClient } = await import(
      pathToFileURL(resolve("legacy/prior-client/index.js")).href
    );
    const priorPrisma = new PriorPrismaClient();
    try {
      const priorMsgs = await priorPrisma.message.findMany({ where: { conversationId: conversation.id } });
      const priorBroadcasts = await priorPrisma.broadcast.findMany({ where: { groupId: group.id } });
      assert.equal(priorMsgs.length, 1);
      assert.equal(priorBroadcasts.length, 1);
      check("prior Prisma client reads history after additive migrations (historic 68b0710 commit not present in independent repo)");
    } finally {
      await priorPrisma.$disconnect();
    }
  }
  return async () => {
    const after = await snapshot();
    for (const record of before[0])
      assert.deepEqual(
        after[0].find((r) => r.id === record.id),
        record,
      );
    for (const record of before[1]) {
      const found = after[1].find((r) => r.id === record.id);
      assert(found);
      const { waPhoneNumberId: _w, ...rest } = found;
      assert.deepEqual(rest, record);
    }
    check("original synthetic records still identical after all operations");
  };
}
