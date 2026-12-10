import { generateOverview, type DocumentOverview } from "../lib/llm.js";
import type { ParsedPage } from "./types.js";

const MAX_EXCERPT_CHARS = 32_000;

export async function generateDocumentOverview(
  title: string,
  pages: ParsedPage[],
): Promise<DocumentOverview | null> {
  const headings: string[] = [];
  const seenHeadings = new Set<string>();
  let excerpt = "";

  for (const page of pages) {
    for (const line of page.markdown.split(/\r?\n/)) {
      const match = /^#{1,6}\s+(.+?)\s*$/.exec(line.trim());
      if (match && match[1] && !seenHeadings.has(match[1])) {
        seenHeadings.add(match[1]);
        headings.push(match[1]);
      }
    }

    if (excerpt.length < MAX_EXCERPT_CHARS && page.markdown.trim().length > 0) {
      const remaining = MAX_EXCERPT_CHARS - excerpt.length;
      const chunk = page.markdown.slice(0, remaining);
      excerpt = excerpt ? `${excerpt}\n\n${chunk}` : chunk;
    }
  }

  if (excerpt.trim().length === 0) {
    return null;
  }

  return generateOverview({ title, headings, excerpt });
}
