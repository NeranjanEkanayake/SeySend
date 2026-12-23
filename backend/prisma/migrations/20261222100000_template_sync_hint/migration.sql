CREATE TABLE "TemplateSyncHint" (
    "wabaId" TEXT NOT NULL PRIMARY KEY,
    "generation" TEXT NOT NULL
);
CREATE INDEX "ManagedTemplate_page" ON "ManagedTemplate" ("wabaId", "updatedAt" DESC, "id");
