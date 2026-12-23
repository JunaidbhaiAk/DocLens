-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'PROCESS_VERSION' BEFORE 'WATCH_OUTS';

-- DropIndex
DROP INDEX "DocumentVersion_status_runAfter_createdAt_idx";

-- AlterTable
ALTER TABLE "DocumentVersion" DROP COLUMN "attempts";

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "leaseToken" UUID,
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "waitingSince" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Job_status_leaseUntil_idx" ON "Job"("status", "leaseUntil");
