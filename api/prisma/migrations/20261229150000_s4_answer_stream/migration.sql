-- Resumable chat answer streams (TECH-10). Answer text lives in Postgres only (never Valkey),
-- cascades on user/conversation delete, and is swept hourly after expiresAt.
CREATE TABLE "AnswerStream" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "userMessageId" UUID NOT NULL,
    "assistantMessageId" UUID,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "stages" JSONB NOT NULL DEFAULT '[]',
    "content" TEXT NOT NULL DEFAULT '',
    "seq" INTEGER NOT NULL DEFAULT 0,
    "finalPayload" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "heartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnswerStream_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AnswerStream_userId_conversationId_status_idx" ON "AnswerStream"("userId", "conversationId", "status");
CREATE INDEX "AnswerStream_status_expiresAt_idx" ON "AnswerStream"("status", "expiresAt");

ALTER TABLE "AnswerStream" ADD CONSTRAINT "AnswerStream_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AnswerStream" ADD CONSTRAINT "AnswerStream_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
