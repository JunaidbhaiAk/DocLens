import { Router } from "express";
import { asyncHandler } from "../lib/errors.js";
import { createStoredFileStream } from "../lib/storage.js";
import { uploadRateLimit } from "../middleware/rateLimits.js";
import { getAuthUserId, requireAuth } from "../middleware/requireAuth.js";
import { uploadSingleFile } from "../middleware/upload.js";
import {
  documentIdParamsSchema,
  renameDocumentSchema,
  versionIdParamsSchema,
} from "./documents.schemas.js";
import * as documentsService from "./documents.service.js";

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

    res.setHeader("Content-Type", version.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("Content-Length", String(version.sizeBytes));

    const stream = createStoredFileStream(version.storageKey);
    stream.on("error", () => {
      if (!res.headersSent) {
        res.status(404).json({ error: { code: "NOT_FOUND", message: "File not found." } });
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  }),
);

documentsRouter.post(
  "/",
  uploadRateLimit,
  uploadSingleFile,
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const document = await documentsService.createDocument(userId, req.file);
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
    const { title } = renameDocumentSchema.parse(req.body);
    const document = await documentsService.renameDocument(userId, id, title);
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
