import { z } from "zod";

export const documentIdParamsSchema = z.object({
  id: z.string().uuid("Invalid document ID."),
});

export const versionIdParamsSchema = z.object({
  id: z.string().uuid("Invalid document ID."),
  versionId: z.string().uuid("Invalid version ID."),
});

export const renameDocumentSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Document title cannot be empty.")
    .max(200, "Document title must be at most 200 characters."),
});
