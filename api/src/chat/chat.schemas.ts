import { z } from "zod";
import { AppError } from "../lib/errors.js";

export const conversationIdParamsSchema = z.object({
  id: z.string().uuid("Invalid conversation ID."),
});

export const streamIdParamsSchema = z.object({
  id: z.string().uuid("Invalid conversation ID."),
  streamId: z.string().uuid("Invalid stream ID."),
});

export const streamResumeQuerySchema = z.object({
  from: z.coerce.number().int().min(0).default(0),
  stageFrom: z.coerce.number().int().min(0).default(0),
});

export const createConversationSchema = z.object({
  scopeDocumentIds: z.array(z.string().uuid("Invalid document ID.")).optional().default([]),
  folderId: z.string().uuid("Invalid folder ID.").nullable().optional(),
});

export const updateConversationSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title cannot be empty.")
    .max(120, "Title must be at most 120 characters.")
    .optional(),
  scopeDocumentIds: z.array(z.string().uuid("Invalid document ID.")).optional(),
  folderId: z.string().uuid("Invalid folder ID.").nullable().optional(),
});

const questionBodySchema = z.object({
  question: z.string().trim().min(1, "Question cannot be empty."),
  reaskMessageId: z.string().uuid("Invalid re-ask message ID.").optional(),
  findAll: z.boolean().optional().default(false),
});

export function parseAskQuestionBody(body: unknown): {
  question: string;
  reaskMessageId?: string;
  findAll: boolean;
} {
  const { question, reaskMessageId, findAll } = questionBodySchema.parse(body);
  if (question.length > 2000) {
    throw new AppError(
      400,
      "QUESTION_TOO_LONG",
      "Question must be at most 2000 characters.",
    );
  }
  return { question, findAll, ...(reaskMessageId ? { reaskMessageId } : {}) };
}
