import { Router } from "express";
import { asyncHandler } from "../lib/errors.js";
import { getAuthUserId, requireAuth } from "../middleware/requireAuth.js";
import {
  createFolderSchema,
  folderIdParamsSchema,
  updateFolderSchema,
} from "./folders.schemas.js";
import * as foldersService from "./folders.service.js";

export const foldersRouter = Router();
export const workspaceRouter = Router();

foldersRouter.use(requireAuth);
workspaceRouter.use(requireAuth);

workspaceRouter.get(
  "/tree",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const tree = await foldersService.getWorkspaceTree(userId);
    res.status(200).json(tree);
  }),
);

foldersRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const body = createFolderSchema.parse(req.body);
    const folder = await foldersService.createFolder(userId, body);
    res.status(201).json(folder);
  }),
);

foldersRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = folderIdParamsSchema.parse(req.params);
    const folder = await foldersService.getFolderDetail(userId, id);
    res.status(200).json(folder);
  }),
);

foldersRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = folderIdParamsSchema.parse(req.params);
    const body = updateFolderSchema.parse(req.body);
    const folder = await foldersService.updateFolder(userId, id, body);
    res.status(200).json(folder);
  }),
);

foldersRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = getAuthUserId(req);
    const { id } = folderIdParamsSchema.parse(req.params);
    const summary = await foldersService.deleteFolder(userId, id);
    res.status(200).json(summary);
  }),
);
