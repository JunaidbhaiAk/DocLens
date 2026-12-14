import { getOutdatedConversationIds } from "../chat/outdatedAnswers.js";
import { deleteDocumentsInTx } from "../documents/documentDeletion.js";
import { type DocumentListDto, documentSelect, toDocumentListDtos } from "../documents/documentDtos.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import { removeFileIfExists } from "../lib/storage.js";
import {
  buildFolderBreadcrumbs,
  type FlatFolderRecord,
  getFolderDepth,
  getSubtreeFolderIds,
  getSubtreeHeight,
  listUserFolderRecords,
  MAX_FOLDER_DEPTH,
  verifyOwnedFolder,
} from "./folders.helpers.js";

export interface WorkspaceFolderNode {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: Date;
  updatedAt: Date;
  documentCount: number;
  subfolderCount: number;
  children: WorkspaceFolderNode[];
  documents: DocumentListDto[];
}

export interface WorkspaceConversationSummary {
  id: string;
  title: string | null;
  folderId: string | null;
  scopeDocumentIds: string[];
  hasOutdatedAnswers: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkspaceTreeDto {
  folders: WorkspaceFolderNode[];
  rootDocuments: DocumentListDto[];
  recentDocuments: DocumentListDto[];
  conversations: WorkspaceConversationSummary[];
}

function buildFolderTree(
  records: FlatFolderRecord[],
  docs: DocumentListDto[],
): { tree: WorkspaceFolderNode[]; rootDocuments: DocumentListDto[] } {
  const docsByFolder = new Map<string, DocumentListDto[]>();
  const rootDocuments: DocumentListDto[] = [];

  for (const doc of docs) {
    if (!doc.folderId) {
      rootDocuments.push(doc);
    } else {
      const list = docsByFolder.get(doc.folderId) ?? [];
      list.push(doc);
      docsByFolder.set(doc.folderId, list);
    }
  }

  const nodeMap = new Map<string, WorkspaceFolderNode>();
  for (const rec of records) {
    const folderDocs = docsByFolder.get(rec.id) ?? [];
    nodeMap.set(rec.id, {
      id: rec.id,
      name: rec.name,
      parentId: rec.parentId,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      documentCount: folderDocs.length,
      subfolderCount: 0,
      children: [],
      documents: folderDocs,
    });
  }

  const roots: WorkspaceFolderNode[] = [];
  for (const rec of records) {
    const node = nodeMap.get(rec.id) as WorkspaceFolderNode;
    if (rec.parentId && nodeMap.has(rec.parentId)) {
      (nodeMap.get(rec.parentId) as WorkspaceFolderNode).children.push(node);
    } else {
      roots.push(node);
    }
  }

  const rollupCounts = (node: WorkspaceFolderNode): { docs: number; folders: number } => {
    let totalDocs = node.documents.length;
    let totalFolders = 0;
    for (const child of node.children) {
      const childTotals = rollupCounts(child);
      totalDocs += childTotals.docs;
      totalFolders += 1 + childTotals.folders;
    }
    node.documentCount = totalDocs;
    node.subfolderCount = totalFolders;
    return { docs: totalDocs, folders: totalFolders };
  };

  for (const root of roots) {
    rollupCounts(root);
  }

  return { tree: roots, rootDocuments };
}

export async function getWorkspaceTree(userId: string): Promise<WorkspaceTreeDto> {
  const [folderRecords, docRows, conversations] = await Promise.all([
    listUserFolderRecords(userId),
    prisma.document.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      select: documentSelect,
    }),
    prisma.conversation.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      take: 50,
      select: {
        id: true,
        title: true,
        folderId: true,
        scopeDocumentIds: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
  ]);

  const [docs, outdatedConvIds] = await Promise.all([
    toDocumentListDtos(docRows),
    getOutdatedConversationIds(
      userId,
      conversations.map((c) => c.id),
    ),
  ]);
  const { tree, rootDocuments } = buildFolderTree(folderRecords, docs);

  return {
    folders: tree,
    rootDocuments,
    recentDocuments: docs.slice(0, 8),
    conversations: conversations.map((conv) => ({
      ...conv,
      hasOutdatedAnswers: outdatedConvIds.has(conv.id),
    })),
  };
}

export async function createFolder(
  userId: string,
  input: { name: string; parentId?: string | null },
) {
  const parentId = input.parentId ?? null;
  if (parentId) {
    const records = await listUserFolderRecords(userId);
    const byId = new Map(records.map((r) => [r.id, r]));
    if (!byId.has(parentId)) {
      throw new AppError(404, "NOT_FOUND", "Parent folder not found.");
    }
    const parentDepth = getFolderDepth(byId, parentId);
    if (parentDepth >= MAX_FOLDER_DEPTH) {
      throw new AppError(
        400,
        "FOLDER_DEPTH_EXCEEDED",
        `Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep.`,
      );
    }
  }

  return prisma.folder.create({
    data: {
      userId,
      name: input.name,
      parentId,
    },
    select: {
      id: true,
      name: true,
      parentId: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export async function getFolderDetail(userId: string, folderId: string) {
  const records = await listUserFolderRecords(userId);
  const byId = new Map(records.map((r) => [r.id, r]));
  const folder = byId.get(folderId);
  if (!folder) {
    throw new AppError(404, "NOT_FOUND", "Folder not found.");
  }

  const subtreeIds = getSubtreeFolderIds(records, folderId);
  const [docRows, conversations] = await Promise.all([
    prisma.document.findMany({
      where: { userId, folderId: { in: subtreeIds } },
      orderBy: { updatedAt: "desc" },
      select: documentSelect,
    }),
    prisma.conversation.findMany({
      where: { userId, folderId },
      orderBy: { updatedAt: "desc" },
      take: 25,
      select: {
        id: true,
        title: true,
        folderId: true,
        scopeDocumentIds: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
  ]);

  const subtreeDocs = await toDocumentListDtos(docRows);
  const { tree } = buildFolderTree(records, subtreeDocs);

  const findNode = (nodes: WorkspaceFolderNode[]): WorkspaceFolderNode | null => {
    for (const node of nodes) {
      if (node.id === folderId) return node;
      const found = findNode(node.children);
      if (found) return found;
    }
    return null;
  };
  const currentNode = findNode(tree);

  return {
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId,
    createdAt: folder.createdAt,
    updatedAt: folder.updatedAt,
    breadcrumbs: buildFolderBreadcrumbs(byId, folderId),
    subfolders: (currentNode?.children ?? []).map((child) => ({
      id: child.id,
      name: child.name,
      parentId: child.parentId,
      documentCount: child.documentCount,
      subfolderCount: child.subfolderCount,
      createdAt: child.createdAt,
      updatedAt: child.updatedAt,
    })),
    documents: subtreeDocs.filter((d) => d.folderId === folderId),
    conversations,
    counts: {
      documents: subtreeDocs.length,
      directDocuments: subtreeDocs.filter((d) => d.folderId === folderId).length,
      subfolders: Math.max(0, subtreeIds.length - 1),
    },
  };
}

export async function updateFolder(
  userId: string,
  folderId: string,
  input: { name?: string; parentId?: string | null },
) {
  await verifyOwnedFolder(userId, folderId);

  if (input.parentId !== undefined) {
    if (input.parentId === folderId) {
      throw new AppError(400, "INVALID_FOLDER_MOVE", "A folder cannot be moved into itself.");
    }
    if (input.parentId !== null) {
      const records = await listUserFolderRecords(userId);
      const byId = new Map(records.map((r) => [r.id, r]));
      if (!byId.has(input.parentId)) {
        throw new AppError(404, "NOT_FOUND", "Target parent folder not found.");
      }
      const subtreeIds = getSubtreeFolderIds(records, folderId);
      if (subtreeIds.includes(input.parentId)) {
        throw new AppError(
          400,
          "INVALID_FOLDER_MOVE",
          "A folder cannot be moved inside one of its subfolders.",
        );
      }
      const targetDepth = getFolderDepth(byId, input.parentId);
      const subtreeHeight = getSubtreeHeight(records, folderId);
      if (targetDepth + subtreeHeight > MAX_FOLDER_DEPTH) {
        throw new AppError(
          400,
          "FOLDER_DEPTH_EXCEEDED",
          `Moving here exceeds the maximum folder depth of ${MAX_FOLDER_DEPTH} levels.`,
        );
      }
    }
  }

  return prisma.folder.update({
    where: { id: folderId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
    },
    select: {
      id: true,
      name: true,
      parentId: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export async function deleteFolder(userId: string, folderId: string) {
  const records = await listUserFolderRecords(userId);
  if (!records.some((r) => r.id === folderId)) {
    throw new AppError(404, "NOT_FOUND", "Folder not found.");
  }

  const subtreeIds = getSubtreeFolderIds(records, folderId);
  const docs = await prisma.document.findMany({
    where: { userId, folderId: { in: subtreeIds } },
    select: {
      id: true,
      versions: { select: { storageKey: true } },
    },
  });

  const storageKeys = docs.flatMap((d) => d.versions.map((v) => v.storageKey));
  await prisma.$transaction(async (tx) => {
    await deleteDocumentsInTx(
      tx,
      docs.map((d) => d.id),
    );
    await tx.folder.delete({ where: { id: folderId } });
  });

  for (const key of storageKeys) {
    await removeFileIfExists(key);
  }

  return {
    deletedDocuments: docs.length,
    deletedFolders: subtreeIds.length,
  };
}
