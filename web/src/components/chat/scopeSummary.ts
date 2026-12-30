import type { DocumentListDto } from "@/lib/types";

export function summarizeScope(
  documents: DocumentListDto[],
  selectedScopeIds: string[],
  scopeFolderId: string | null,
) {
  const readyDocs = documents.filter((d) => d.currentVersion !== null);
  const processingDocs = documents.filter((d) => d.pendingVersion !== null || Boolean(d.preparing));
  const isAllScope = selectedScopeIds.length === 0 && !scopeFolderId;
  const activeScopeCount = isAllScope
    ? readyDocs.length
    : selectedScopeIds.length > 0
      ? selectedScopeIds.length
      : readyDocs.filter((d) => d.folderId === scopeFolderId).length;

  const isDocInScope = (doc: DocumentListDto): boolean => {
    if (isAllScope) return true;
    if (selectedScopeIds.length > 0) return selectedScopeIds.includes(doc.id);
    return doc.folderId === scopeFolderId;
  };

  return { readyDocs, processingDocs, isAllScope, activeScopeCount, isDocInScope };
}
