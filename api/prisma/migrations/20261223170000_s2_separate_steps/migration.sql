-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'OVERVIEW';

-- CreateTable
CREATE TABLE "ParsedText" (
    "versionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "complete" BOOLEAN NOT NULL,
    "pageCount" INTEGER,
    "pages" JSONB NOT NULL,
    "parseStats" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ParsedText_pkey" PRIMARY KEY ("versionId")
);

-- CreateIndex
CREATE INDEX "ParsedText_userId_idx" ON "ParsedText"("userId");

-- CreateIndex
CREATE INDEX "ParsedText_createdAt_idx" ON "ParsedText"("createdAt");

-- AddForeignKey
ALTER TABLE "ParsedText" ADD CONSTRAINT "ParsedText_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "DocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParsedText" ADD CONSTRAINT "ParsedText_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

