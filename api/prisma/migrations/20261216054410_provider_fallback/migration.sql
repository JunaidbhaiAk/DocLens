-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'EMBED_BACKFILL';

-- AlterTable
ALTER TABLE "Chunk" ADD COLUMN     "embeddingAlt" vector(2048),
ALTER COLUMN "embedding" DROP NOT NULL;
