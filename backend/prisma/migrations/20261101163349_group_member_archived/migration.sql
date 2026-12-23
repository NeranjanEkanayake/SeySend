-- AlterTable
ALTER TABLE "GroupMember" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "GroupMember_groupId_archivedAt_idx" ON "GroupMember"("groupId", "archivedAt");
