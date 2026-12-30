import type { DocumentListDto } from "@/lib/types";

export function suggestQuestions(
  documents: DocumentListDto[],
  scopeIds: string[],
  folderId: string | null,
): string[] {
  const scopedDocs = documents.filter((d) => {
    if (scopeIds.length > 0) return scopeIds.includes(d.id);
    if (folderId) return d.folderId === folderId;
    return true;
  });
  const isSingleDoc = scopeIds.length === 1 && !folderId;
  const watchOutPrompts = isSingleDoc
    ? scopedDocs.flatMap((d) => d.watchOutQuestions).slice(0, 2)
    : [];
  const overviewPrompts = scopedDocs.flatMap((d) => d.suggestedQuestions);
  const seen = new Set<string>();
  const combined: string[] = [];
  for (const q of [...watchOutPrompts, ...overviewPrompts]) {
    const key = q.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    combined.push(q);
    if (combined.length >= 4) break;
  }
  return combined;
}
