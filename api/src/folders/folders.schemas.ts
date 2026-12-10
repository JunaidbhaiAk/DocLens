import { z } from "zod";

export const folderIdParamsSchema = z.object({
  id: z.string().uuid("Invalid folder ID."),
});

const folderNameSchema = z
  .string()
  .trim()
  .min(1, "Folder name cannot be empty.")
  .max(120, "Folder name must be at most 120 characters.");

export const createFolderSchema = z.object({
  name: folderNameSchema,
  parentId: z.string().uuid("Invalid parent folder ID.").nullable().optional(),
});

export const updateFolderSchema = z
  .object({
    name: folderNameSchema.optional(),
    parentId: z.string().uuid("Invalid parent folder ID.").nullable().optional(),
  })
  .refine((data) => data.name !== undefined || data.parentId !== undefined, {
    message: "Provide a folder name or parent folder.",
  });
