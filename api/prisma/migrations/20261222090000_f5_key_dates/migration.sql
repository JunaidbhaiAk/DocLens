-- CreateEnum
CREATE TYPE "KeyDateType" AS ENUM ('RENEWAL', 'EXPIRY', 'PAYMENT_DUE', 'NOTICE_DEADLINE', 'OTHER_DEADLINE');

-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'KEY_DATES';

-- AlterTable
ALTER TABLE "DocumentVersion" ADD COLUMN     "keyDatesCapped" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "keyDatesScannedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "KeyDate" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "type" "KeyDateType" NOT NULL,
    "title" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "page" INTEGER,
    "sectionPath" TEXT,
    "dateText" TEXT NOT NULL,
    "date" DATE,

    CONSTRAINT "KeyDate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "KeyDate_userId_versionId_idx" ON "KeyDate"("userId", "versionId");

-- CreateIndex
CREATE INDEX "KeyDate_documentId_idx" ON "KeyDate"("documentId");

-- CreateIndex
CREATE INDEX "KeyDate_versionId_idx" ON "KeyDate"("versionId");

-- AddForeignKey
ALTER TABLE "KeyDate" ADD CONSTRAINT "KeyDate_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KeyDate" ADD CONSTRAINT "KeyDate_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KeyDate" ADD CONSTRAINT "KeyDate_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "DocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

