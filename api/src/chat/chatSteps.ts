import type { RetrievedChunk } from "./retrieval.js";

const MAX_PAGE_ENTRIES = 6;
const MAX_QUERY_CHARS = 200;

// Status events must carry only ids, titles, page numbers and counts. Passage text is untrusted
// document content and must never travel through this side channel.
export function understandingDetail(searchQuery: string) {
  return { query: searchQuery.slice(0, MAX_QUERY_CHARS) };
}

export function foundDetail(chunks: RetrievedChunk[]) {
  const documents = new Map<string, string>();
  const pages = new Map<string, { documentId: string; title: string; page: number | null }>();
  for (const chunk of chunks) {
    documents.set(chunk.documentId, chunk.documentTitle);
    const key = `${chunk.documentId}:${chunk.pageStart ?? "none"}`;
    if (!pages.has(key) && pages.size < MAX_PAGE_ENTRIES) {
      pages.set(key, {
        documentId: chunk.documentId,
        title: chunk.documentTitle,
        page: chunk.pageStart,
      });
    }
  }
  return {
    passages: chunks.length,
    documents: [...documents].map(([id, title]) => ({ id, title })),
    pages: [...pages.values()],
  };
}

// Find all progress (F3): counts only, like every other status detail.
export function readingDetail(read: number, total: number) {
  return { read, total };
}
