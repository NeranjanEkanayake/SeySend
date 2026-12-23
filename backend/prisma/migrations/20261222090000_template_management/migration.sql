-- CreateTable
CREATE TABLE "ManagedTemplate" (
    "id" TEXT NOT NULL,
    "wabaId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "samples" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "workflow" TEXT NOT NULL DEFAULT 'DRAFT',
    "metaId" TEXT,
    "metaStatus" TEXT,
    "effectiveCategory" TEXT,
    "rejection" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "discardedAt" TIMESTAMP(3),

    CONSTRAINT "ManagedTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplateSubmission" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "wabaId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'QUEUED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "metaId" TEXT,
    "errorCode" TEXT,

    CONSTRAINT "TemplateSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplateStatusEvent" (
    "id" TEXT NOT NULL,
    "wabaId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "submissionId" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TemplateStatusEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplatePermission" (
    "wabaId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "canEdit" BOOLEAN NOT NULL DEFAULT false,
    "canSubmit" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TemplatePermission_pkey" PRIMARY KEY ("wabaId","userId")
);

-- CreateTable
CREATE TABLE "TemplateAudit" (
    "id" TEXT NOT NULL,
    "wabaId" TEXT NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TemplateAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ManagedTemplate_wabaId_workflow_idx" ON "ManagedTemplate"("wabaId", "workflow");

-- CreateIndex
CREATE UNIQUE INDEX "ManagedTemplate_wabaId_metaId_key" ON "ManagedTemplate"("wabaId", "metaId");

-- CreateIndex
CREATE INDEX "TemplateSubmission_wabaId_state_createdAt_idx" ON "TemplateSubmission"("wabaId", "state", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TemplateSubmission_templateId_revision_key" ON "TemplateSubmission"("templateId", "revision");

-- CreateIndex
CREATE INDEX "TemplateStatusEvent_wabaId_templateId_createdAt_idx" ON "TemplateStatusEvent"("wabaId", "templateId", "createdAt");

-- CreateIndex
CREATE INDEX "TemplateAudit_wabaId_createdAt_idx" ON "TemplateAudit"("wabaId", "createdAt");

-- AddForeignKey
ALTER TABLE "TemplateSubmission" ADD CONSTRAINT "TemplateSubmission_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ManagedTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- At most one live local record for a name/language pair. Allow discarded drafts to release it.
CREATE UNIQUE INDEX "ManagedTemplate_active_variant" ON "ManagedTemplate" ("wabaId","name","language")
WHERE "discardedAt" IS NULL;
CREATE UNIQUE INDEX "TemplateSubmission_active" ON "TemplateSubmission" ("templateId")
WHERE "state" IN ('QUEUED','POSTING','SUBMISSION_UNKNOWN');
ALTER TABLE "TemplatePermission" ADD CHECK (NOT "canSubmit" OR "canEdit");
