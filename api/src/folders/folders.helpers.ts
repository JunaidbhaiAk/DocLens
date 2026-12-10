import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";

export const MAX_FOLDER_DEPTH = 3;

export interface FlatFolderRecord {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function listUserFolderRecords(userId: string): Promise<FlatFolderRecord[]> {
  return prisma.folder.findMany({
    where: { userId },
    orderBy: [{ name: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      parentId: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export async function verifyOwnedFolder(userId: string, folderId: string): Promise<FlatFolderRecord> {
  const folder = await prisma.folder.findFirst({
    where: { id: folderId, userId },
    select: { id: true, name: true, parentId: true, createdAt: true, updatedAt: true },
  });
  if (!folder) {
    throw new AppError(404, "NOT_FOUND", "Folder not found.");
  }
  return folder;
}

export function getFolderDepth(byId: Map<string, FlatFolderRecord>, folderId: string): number {
  let depth = 0;
  let currentId: string | null = folderId;
  const seen = new Set<string>();

  while (currentId) {
    if (seen.has(currentId)) {
      throw new AppError(400, "INVALID_FOLDER_MOVE", "Invalid folder hierarchy.");
    }
    seen.add(currentId);
    const node = byId.get(currentId);
    if (!node) {
      throw new AppError(404, "NOT_FOUND", "Folder not found.");
    }
    depth += 1;
    currentId = node.parentId;
  }

  return depth;
}

export function buildFolderBreadcrumbs(
  byId: Map<string, FlatFolderRecord>,
  folderId: string,
): Array<{ id: string; name: string }> {
  const trail: Array<{ id: string; name: string }> = [];
  let currentId: string | null = folderId;
  const seen = new Set<string>();

  while (currentId) {
    if (seen.has(currentId)) break;
    seen.add(currentId);
    const node = byId.get(currentId);
    if (!node) break;
    trail.push({ id: node.id, name: node.name });
    currentId = node.parentId;
  }

  return trail.reverse();
}

export function getSubtreeFolderIds(
  records: FlatFolderRecord[],
  rootId: string,
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const row of records) {
    if (row.parentId) {
      const list = childrenByParent.get(row.parentId) ?? [];
      list.push(row.id);
      childrenByParent.set(row.parentId, list);
    }
  }

  const result: string[] = [];
  const queue: string[] = [rootId];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    result.push(id);
    for (const childId of childrenByParent.get(id) ?? []) {
      queue.push(childId);
    }
  }
  return result;
}

export function getSubtreeHeight(records: FlatFolderRecord[], rootId: string): number {
  const childrenByParent = new Map<string, string[]>();
  for (const row of records) {
    if (row.parentId) {
      const list = childrenByParent.get(row.parentId) ?? [];
      list.push(row.id);
      childrenByParent.set(row.parentId, list);
    }
  }

  const measure = (id: string): number => {
    const kids = childrenByParent.get(id) ?? [];
    if (kids.length === 0) return 1;
    return 1 + Math.max(...kids.map(measure));
  };

  return measure(rootId);
}

export async function collectOwnedSubtreeIds(userId: string, folderId: string): Promise<string[]> {
  const records = await listUserFolderRecords(userId);
  if (!records.some((r) => r.id === folderId)) {
    throw new AppError(404, "NOT_FOUND", "Folder not found.");
  }
  return getSubtreeFolderIds(records, folderId);
}
