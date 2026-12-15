import { Router } from "express";
import { asyncHandler } from "../lib/errors.js";
import { resolveStoragePath } from "../lib/storage.js";
import { uploadRateLimit } from "../middleware/rateLimits.js";
import { getAuthUserId, requireAuth } from "../middleware/requireAuth.js";
import { uploadSingleFile } from "../middleware/upload.js";
import {
  documentIdParamsSchema,
  renameDocumentSchema,
  uploadDocumentFieldsSchema,
  versionIdParamsSchema,
} from "./documents.schemas.js";
import * as documentsService from "./documents.service.js";
import * as versionChangesService from "./versionChanges.service.js";
import * as watchOutsService from "./watchOuts.service.js";

export const documentsRouter = Router();

documentsRouter.use(requireAuth);

documentsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const documents = await documentsService.listDocuments(userId);
    res.status(200).json({ documents });
  }),
);

documentsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = documentIdParamsSchema.parse(req.params);
    const document = await documentsService.getDocumentDetail(userId, id);
    res.status(200).json(document);
  }),
);

documentsRouter.get(
  "/:id/versions/:versionId/file",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id, versionId } = versionIdParamsSchema.parse(req.params);
    const version = await documentsService.getOwnedVersionFile(userId, id, versionId);

    const filePath = resolveStoragePath(version.storageKey);
    res.sendFile(
      filePath,
      {
        headers: {
          "Content-Type": version.mimeType,
          "X-Content-Type-Options": "nosniff",
          "Content-Disposition": "inline",
          "Cache-Control": "private, max-age=31536000, immutable",
        },
      },
      (err) => {
        if (err && !res.headersSent) {
          res.status(404).json({ error: { code: "NOT_FOUND", message: "File not found." } });
        }
      },
    );
  }),
);

documentsRouter.post(
  "/",
  uploadRateLimit,
  uploadSingleFile,
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { folderId } = uploadDocumentFieldsSchema.parse(req.body ?? {});
    const document = await documentsService.createDocument(userId, req.file, folderId);
    res.status(201).json(document);
  }),
);

documentsRouter.post(
  "/:id/versions",
  uploadRateLimit,
  uploadSingleFile,
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = documentIdParamsSchema.parse(req.params);
    const document = await documentsService.createDocumentVersion(userId, id, req.file);
    res.status(201).json(document);
  }),
);

documentsRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = documentIdParamsSchema.parse(req.params);
    const input = renameDocumentSchema.parse(req.body);
    const document = await documentsService.updateDocument(userId, id, input);
    res.status(200).json(document);
  }),
);

documentsRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = documentIdParamsSchema.parse(req.params);
    await documentsService.deleteDocument(userId, id);
    res.status(204).send();
  }),
);

documentsRouter.delete(
  "/:id/versions/:versionId",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id, versionId } = versionIdParamsSchema.parse(req.params);
    await documentsService.deleteDocumentVersion(userId, id, versionId);
    res.status(204).send();
  }),
);

documentsRouter.get(
  "/:id/versions/:versionId/changes",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id, versionId } = versionIdParamsSchema.parse(req.params);
    const result = await versionChangesService.getVersionChangesDetail(userId, id, versionId);
    res.status(200).json(result);
  }),
);

documentsRouter.post(
  "/:id/versions/:versionId/changes/retry",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id, versionId } = versionIdParamsSchema.parse(req.params);
    const result = await versionChangesService.retryVersionChanges(userId, id, versionId);
    res.status(200).json(result);
  }),
);

documentsRouter.post(
  "/:id/watch-outs",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = documentIdParamsSchema.parse(req.params);
    const result = await watchOutsService.generateDocumentWatchOutsOnDemand(userId, id);
    res.status(200).json(result);
  }),
);
