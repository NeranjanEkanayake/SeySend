-- CreateTable
CREATE TABLE "GroupFolder" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GroupFolder_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Group" ADD COLUMN "folderId" TEXT;

-- CreateIndex
CREATE INDEX "GroupFolder_createdById_idx" ON "GroupFolder"("createdById");

-- CreateIndex
CREATE INDEX "Group_folderId_idx" ON "Group"("folderId");

-- AddForeignKey
ALTER TABLE "GroupFolder" ADD CONSTRAINT "GroupFolder_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Group" ADD CONSTRAINT "Group_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "GroupFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
