-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "verification" JSONB;

-- AlterTable
ALTER TABLE "MessageCitation" ADD COLUMN     "supportingText" TEXT;
