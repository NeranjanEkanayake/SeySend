-- CreateTable
CREATE TABLE "WaPhoneLine" (
    "id" TEXT NOT NULL,
    "phoneNumberId" TEXT NOT NULL,
    "displayPhone" TEXT NOT NULL,
    "label" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WaPhoneLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserWaAccess" (
    "userId" TEXT NOT NULL,
    "waPhoneLineId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserWaAccess_pkey" PRIMARY KEY ("userId","waPhoneLineId")
);

-- CreateIndex
CREATE UNIQUE INDEX "WaPhoneLine_phoneNumberId_key" ON "WaPhoneLine"("phoneNumberId");

-- CreateIndex
CREATE INDEX "UserWaAccess_waPhoneLineId_idx" ON "UserWaAccess"("waPhoneLineId");

-- AddForeignKey
ALTER TABLE "UserWaAccess" ADD CONSTRAINT "UserWaAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserWaAccess" ADD CONSTRAINT "UserWaAccess_waPhoneLineId_fkey" FOREIGN KEY ("waPhoneLineId") REFERENCES "WaPhoneLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;
