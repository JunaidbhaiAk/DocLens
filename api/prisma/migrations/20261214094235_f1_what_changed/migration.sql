-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "reaskedFromMessageId" UUID;

-- CreateTable
CREATE TABLE "VersionChangeSummary" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "fromVersionId" UUID NOT NULL,
    "toVersionId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "totalChanges" INTEGER NOT NULL DEFAULT 0,
    "mostlyChanged" BOOLEAN NOT NULL DEFAULT false,
    "changes" JSONB NOT NULL DEFAULT '[]',
    "pendingDiffs" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VersionChangeSummary_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VersionChangeSummary_toVersionId_key" ON "VersionChangeSummary"("toVersionId");

-- CreateIndex
CREATE INDEX "VersionChangeSummary_userId_documentId_idx" ON "VersionChangeSummary"("userId", "documentId");

-- CreateIndex
CREATE INDEX "VersionChangeSummary_fromVersionId_idx" ON "VersionChangeSummary"("fromVersionId");

-- CreateIndex
CREATE INDEX "Message_reaskedFromMessageId_idx" ON "Message"("reaskedFromMessageId");

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_reaskedFromMessageId_fkey" FOREIGN KEY ("reaskedFromMessageId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VersionChangeSummary" ADD CONSTRAINT "VersionChangeSummary_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VersionChangeSummary" ADD CONSTRAINT "VersionChangeSummary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VersionChangeSummary" ADD CONSTRAINT "VersionChangeSummary_fromVersionId_fkey" FOREIGN KEY ("fromVersionId") REFERENCES "DocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VersionChangeSummary" ADD CONSTRAINT "VersionChangeSummary_toVersionId_fkey" FOREIGN KEY ("toVersionId") REFERENCES "DocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
