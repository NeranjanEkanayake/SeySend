-- Additive migration for SeySend Enterprise 40 Plus:
-- - Multi-number WaPhoneLine metadata (wabaId, department, status, credentialKey, disabledAt)
-- - Soft offboarding on User (offboardedAt) to release seats while preserving full history
-- - Organization-defined Departments/Projects (Department, UserDepartment)
-- - Line-scoped Communities (GroupFolder.waPhoneNumberId), Groups (Group.waPhoneNumberId, departmentId),
--   explicit GroupAccess, and Broadcast.waPhoneNumberId.
-- Strictly additive schema changes only.

-- AlterTable: User
ALTER TABLE "User" ADD COLUMN "offboardedAt" TIMESTAMP(3);
CREATE INDEX "User_offboardedAt_idx" ON "User"("offboardedAt");

-- AlterTable: WaPhoneLine
ALTER TABLE "WaPhoneLine" ADD COLUMN "wabaId" TEXT;
ALTER TABLE "WaPhoneLine" ADD COLUMN "department" TEXT;
ALTER TABLE "WaPhoneLine" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'CONNECTED';
ALTER TABLE "WaPhoneLine" ADD COLUMN "credentialKey" TEXT;
ALTER TABLE "WaPhoneLine" ADD COLUMN "disabledAt" TIMESTAMP(3);

-- CreateTable: Department
CREATE TABLE "Department" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'DEPARTMENT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Department_name_key" ON "Department"("name");

-- CreateTable: UserDepartment
CREATE TABLE "UserDepartment" (
    "userId" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserDepartment_pkey" PRIMARY KEY ("userId","departmentId")
);
CREATE INDEX "UserDepartment_departmentId_idx" ON "UserDepartment"("departmentId");

ALTER TABLE "UserDepartment" ADD CONSTRAINT "UserDepartment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserDepartment" ADD CONSTRAINT "UserDepartment_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable: GroupFolder (Communities)
ALTER TABLE "GroupFolder" ADD COLUMN "waPhoneNumberId" TEXT;
CREATE INDEX "GroupFolder_waPhoneNumberId_idx" ON "GroupFolder"("waPhoneNumberId");

-- AlterTable: Group
ALTER TABLE "Group" ADD COLUMN "waPhoneNumberId" TEXT;
ALTER TABLE "Group" ADD COLUMN "departmentId" TEXT;
CREATE INDEX "Group_waPhoneNumberId_idx" ON "Group"("waPhoneNumberId");
CREATE INDEX "Group_departmentId_idx" ON "Group"("departmentId");

ALTER TABLE "Group" ADD CONSTRAINT "Group_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: GroupAccess
CREATE TABLE "GroupAccess" (
    "groupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupAccess_pkey" PRIMARY KEY ("groupId","userId")
);
CREATE INDEX "GroupAccess_userId_idx" ON "GroupAccess"("userId");

ALTER TABLE "GroupAccess" ADD CONSTRAINT "GroupAccess_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupAccess" ADD CONSTRAINT "GroupAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable: Broadcast
ALTER TABLE "Broadcast" ADD COLUMN "waPhoneNumberId" TEXT;
CREATE INDEX "Broadcast_waPhoneNumberId_idx" ON "Broadcast"("waPhoneNumberId");

-- Safe, deterministic backfill for legacy single-number records:
-- Only backfill Broadcast.waPhoneNumberId when all linked messages of that broadcast share one unique conversation phone number.
UPDATE "Broadcast" b
SET "waPhoneNumberId" = sub."waPhoneNumberId"
FROM (
    SELECT m."broadcastId", MIN(c."waPhoneNumberId") AS "waPhoneNumberId"
    FROM "Message" m
    JOIN "Conversation" c ON c."id" = m."conversationId"
    WHERE m."broadcastId" IS NOT NULL
    GROUP BY m."broadcastId"
    HAVING COUNT(DISTINCT c."waPhoneNumberId") = 1
) sub
WHERE b."id" = sub."broadcastId" AND b."waPhoneNumberId" IS NULL;

-- Only backfill Group.waPhoneNumberId when all messages sent in that group belong to one unique phone number.
UPDATE "Group" g
SET "waPhoneNumberId" = sub."waPhoneNumberId"
FROM (
    SELECT m."groupId", MIN(c."waPhoneNumberId") AS "waPhoneNumberId"
    FROM "Message" m
    JOIN "Conversation" c ON c."id" = m."conversationId"
    WHERE m."groupId" IS NOT NULL
    GROUP BY m."groupId"
    HAVING COUNT(DISTINCT c."waPhoneNumberId") = 1
) sub
WHERE g."id" = sub."groupId" AND g."waPhoneNumberId" IS NULL;
