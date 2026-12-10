import { Router } from "express";
import { asyncHandler } from "../lib/errors.js";
import { uploadRateLimit } from "../middleware/rateLimits.js";
import { getAuthUserId, requireAuth } from "../middleware/requireAuth.js";
import { uploadSingleFile } from "../middleware/upload.js";
import { documentIdParamsSchema, renameDocumentSchema } from "./documents.schemas.js";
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
