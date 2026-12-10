import { z } from "zod";

export const documentIdParamsSchema = z.object({
  id: z.string().uuid("Invalid document ID."),
});

export const versionIdParamsSchema = z.object({
  id: z.string().uuid("Invalid document ID."),
  versionId: z.string().uuid("Invalid version ID."),
});

export const uploadDocumentFieldsSchema = z.object({
  folderId: z.preprocess(
    (v) => (v === "" || v === "null" ? null : v),
    z.string().uuid("Invalid folder ID.").nullable().optional(),
  ),
});

export const renameDocumentSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Document title cannot be empty.")
      .max(200, "Document title must be at most 200 characters.")
      .optional(),
    folderId: z.string().uuid("Invalid folder ID.").nullable().optional(),
  })
  .refine((data) => data.title !== undefined || data.folderId !== undefined, {
    message: "Provide a document title or folder.",
  });
