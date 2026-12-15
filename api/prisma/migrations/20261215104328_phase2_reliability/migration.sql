-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('WATCH_OUTS', 'CHANGE_SUMMARY');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');

-- DropIndex
DROP INDEX "DocumentVersion_status_createdAt_idx";

-- AlterTable
ALTER TABLE "DocumentVersion" ADD COLUMN     "runAfter" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Job" (
    "id" UUID NOT NULL,
    "type" "JobType" NOT NULL,
    "userId" UUID NOT NULL,
    "targetId" UUID NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAfter" TIMESTAMP(3),
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Job_status_runAfter_idx" ON "Job"("status", "runAfter");

-- CreateIndex
CREATE INDEX "Job_type_targetId_status_idx" ON "Job"("type", "targetId", "status");

-- CreateIndex
CREATE INDEX "DocumentVersion_status_runAfter_createdAt_idx" ON "DocumentVersion"("status", "runAfter", "createdAt");

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
