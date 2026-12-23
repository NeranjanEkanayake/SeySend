-- Existing drafts and submitted definitions remain body-only by default.
ALTER TABLE "ManagedTemplate"
  ADD COLUMN "header" TEXT,
  ADD COLUMN "footer" TEXT,
  ADD COLUMN "variables" JSONB NOT NULL DEFAULT '[]'::jsonb;
