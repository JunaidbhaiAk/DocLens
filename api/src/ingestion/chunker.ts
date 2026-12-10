import {
  estimateTokens,
  extractOverlapTail,
  parsePageBlocks,
  splitLongParagraph,
  splitTableIntoParts,
  TARGET_TEXT_TOKENS,
} from "./chunkBlocks.js";
import type { ParsedPage } from "./types.js";

export { estimateTokens };

export interface ChunkOutput {
  chunkIndex: number;
  kind: "TEXT" | "TABLE";
  content: string;
  embedText: string;
  sectionPath: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  tokenCount: number;
}

interface HeadingEntry {
  level: number;
  text: string;
}

interface ParagraphUnit {
  text: string;
  page: number | null;
}

export function formatEmbedText(
  title: string,
  sectionPath: string | null,
  pageStart: number | null,
  content: string,
): string {
  const section = sectionPath ?? "None";
  const page = pageStart !== null ? String(pageStart) : "N/A";
  return `Document: ${title}\nSection: ${section}\nPage: ${page}\n\n${content}`;
}

export function chunkDocument(input: { title: string; pages: ParsedPage[] }): ChunkOutput[] {
  const chunks: ChunkOutput[] = [];
  const headingStack: HeadingEntry[] = [];
  let pendingParagraphs: ParagraphUnit[] = [];
  let carryOverlap: ParagraphUnit | null = null;

  const getSectionPath = (): string | null =>
    headingStack.length > 0 ? headingStack.map((h) => h.text).join(" > ") : null;

  const pushChunk = (
    kind: "TEXT" | "TABLE",
    content: string,
    sectionPath: string | null,
    pageStart: number | null,
    pageEnd: number | null,
  ) => {
    const trimmed = content.trim();
    if (!trimmed) {
      return;
    }
    chunks.push({
      chunkIndex: chunks.length,
      kind,
      content: trimmed,
      embedText: formatEmbedText(input.title, sectionPath, pageStart, trimmed),
      sectionPath,
      pageStart,
      pageEnd,
      tokenCount: estimateTokens(trimmed),
    });
  };

  const emitUnits = (units: ParagraphUnit[], sectionPath: string | null) => {
    const emitted = units.map((u) => u.text).join("\n\n");
    const pages = units.map((u) => u.page).filter((p): p is number => p !== null);
    pushChunk("TEXT", emitted, sectionPath, pages[0] ?? null, pages[pages.length - 1] ?? null);
    return emitted;
  };

  const flushTextBuffer = (resetOverlap: boolean) => {
    if (pendingParagraphs.length === 0) {
      if (resetOverlap) {
        carryOverlap = null;
      }
      return;
    }

    const sectionPath = getSectionPath();
    const atomicUnits = pendingParagraphs.flatMap((para) =>
      splitLongParagraph(para.text).map((piece) => ({ text: piece, page: para.page })),
    );

    let currentUnits: ParagraphUnit[] = carryOverlap ? [carryOverlap] : [];
    for (const unit of atomicUnits) {
      const candidate = [...currentUnits, unit].map((u) => u.text).join("\n\n");
      if (estimateTokens(candidate) > TARGET_TEXT_TOKENS && currentUnits.length > 0) {
        const emitted = emitUnits(currentUnits, sectionPath);
        const overlapText = extractOverlapTail(emitted);
        const lastPage = currentUnits[currentUnits.length - 1]?.page ?? unit.page;
        currentUnits = overlapText ? [{ text: overlapText, page: lastPage }, unit] : [unit];
      } else {
        currentUnits.push(unit);
      }
    }

    if (currentUnits.length > 0) {
      const emitted = emitUnits(currentUnits, sectionPath);
      const overlapText = extractOverlapTail(emitted);
      const lastPage = currentUnits[currentUnits.length - 1]?.page ?? null;
      carryOverlap = !resetOverlap && overlapText ? { text: overlapText, page: lastPage } : null;
    }

    pendingParagraphs = [];
    if (resetOverlap) {
      carryOverlap = null;
    }
  };

  for (const page of input.pages) {
    for (const block of parsePageBlocks(page)) {
      if (block.type === "heading" && block.level !== undefined) {
        flushTextBuffer(true);
        while (
          headingStack.length > 0 &&
          (headingStack[headingStack.length - 1]?.level ?? 0) >= block.level
        ) {
          headingStack.pop();
        }
        headingStack.push({ level: block.level, text: block.text });
        continue;
      }

      if (block.type === "table") {
        flushTextBuffer(true);
        const sectionPath = getSectionPath();
        for (const part of splitTableIntoParts(block.text, block.caption ?? null)) {
          pushChunk("TABLE", part, sectionPath, block.page, block.page);
        }
        continue;
      }

      pendingParagraphs.push({ text: block.text, page: block.page });
    }
  }

  flushTextBuffer(true);
  return chunks;
}
