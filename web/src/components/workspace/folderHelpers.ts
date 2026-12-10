import type { DocumentListDto, WorkspaceFolderNode } from "@/lib/types";

export interface FlattenedFolder {
  id: string;
  name: string;
  parentId: string | null;
  depth: number;
  documentCount: number;
  subfolderCount: number;
  subtreeHeight: number;
}

function measureHeight(node: WorkspaceFolderNode): number {
  if (node.children.length === 0) return 1;
  return 1 + Math.max(...node.children.map(measureHeight));
}

export function flattenFolderTree(
  nodes: WorkspaceFolderNode[],
  depth = 1,
): FlattenedFolder[] {
  const result: FlattenedFolder[] = [];
  for (const node of nodes) {
    result.push({
      id: node.id,
      name: node.name,
      parentId: node.parentId,
      depth,
      documentCount: node.documentCount,
      subfolderCount: node.subfolderCount,
      subtreeHeight: measureHeight(node),
    });
    result.push(...flattenFolderTree(node.children, depth + 1));
  }
  return result;
}

export function flattenAllDocuments(
  nodes: WorkspaceFolderNode[],
  rootDocs: DocumentListDto[],
): DocumentListDto[] {
  const seen = new Set<string>();
  const all: DocumentListDto[] = [];

  const pushUnique = (doc: DocumentListDto) => {
    if (!seen.has(doc.id)) {
      seen.add(doc.id);
      all.push(doc);
    }
  };

  for (const doc of rootDocs) pushUnique(doc);

  const walk = (folders: WorkspaceFolderNode[]) => {
    for (const folder of folders) {
      for (const doc of folder.documents) pushUnique(doc);
      walk(folder.children);
    }
  };
  walk(nodes);

  return all;
}

export function getDescendantIds(
  nodes: WorkspaceFolderNode[],
  folderId: string,
): Set<string> {
  const ids = new Set<string>();
  const collect = (node: WorkspaceFolderNode) => {
    ids.add(node.id);
    for (const child of node.children) collect(child);
  };
  const find = (list: WorkspaceFolderNode[]): WorkspaceFolderNode | null => {
    for (const n of list) {
      if (n.id === folderId) return n;
      const hit = find(n.children);
      if (hit) return hit;
    }
    return null;
  };
  const root = find(nodes);
  if (root) collect(root);
  return ids;
}
