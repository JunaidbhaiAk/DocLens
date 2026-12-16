import type { ParsedPage } from "./types.js";

export const TARGET_TEXT_TOKENS = 500;
export const OVERLAP_TOKENS = 60;
export const MAX_TABLE_TOKENS = 800;

export interface BlockEvent {
  type: "heading" | "paragraph" | "table";
  level?: number;
  text: string;
  caption?: string | null;
  page: number | null;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function isHeadingLine(line: string): { level: number; text: string } | null {
  const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
  if (!match || !match[1] || !match[2]) {
    return null;
  }
  return { level: match[1].length, text: match[2] };
}

function isTableLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length >= 2;
}

function isTableSeparatorLine(line: string): boolean {
  return /^\|(?:\s*:?-+:?\s*\|)+$/.test(line.trim());
}

export function parsePageBlocks(page: ParsedPage): BlockEvent[] {
  const lines = page.markdown.split(/\r?\n/);
  const events: BlockEvent[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    const text = paragraphLines.join("\n").trim();
    paragraphLines = [];
    if (text.length > 0) {
      events.push({ type: "paragraph", text, page: page.page });
    }
  };

  let i = 0;
  while (i < lines.length) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.length === 0) {
      flushParagraph();
      i++;
      continue;
    }

    const heading = isHeadingLine(trimmed);
    if (heading) {
      flushParagraph();
      events.push({ type: "heading", level: heading.level, text: heading.text, page: page.page });
      i++;
      continue;
    }

    if (isTableLine(trimmed) && i + 1 < lines.length && isTableLine(lines[i + 1] ?? "")) {
      let caption: string | null = null;
      if (paragraphLines.length === 1) {
        const candidate = (paragraphLines[0] ?? "").trim();
        if (candidate.length > 0 && candidate.length <= 160) {
          caption = candidate;
          paragraphLines = [];
        }
      }
      flushParagraph();

      const tableLines: string[] = [];
      while (i < lines.length && isTableLine(lines[i] ?? "")) {
        tableLines.push((lines[i] ?? "").trim());
        i++;
      }
      events.push({ type: "table", text: tableLines.join("\n"), caption, page: page.page });
      continue;
    }

    paragraphLines.push(trimmed);
    i++;
  }

  flushParagraph();
  return events;
}

// A piece leaves room for the overlap tail the next chunk starts with, so even a chunk made only of
// hard-split pieces stays within TARGET_TEXT_TOKENS.
const HARD_SPLIT_CHARS = (TARGET_TEXT_TOKENS - OVERLAP_TOKENS - 1) * 4;

/** Cuts text with no usable break (minified JSON, a CSV line, CJK without spaces) by length. */
function hardSplit(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + HARD_SPLIT_CHARS, text.length);
    // Never cut between the two halves of a surrogate pair (an emoji or rare CJK character).
    const code = text.charCodeAt(end);
    if (end < text.length && code >= 0xdc00 && code <= 0xdfff) {
      end--;
    }
    pieces.push(text.slice(start, end));
    start = end;
  }
  return pieces;
}

function splitLongSentence(sentence: string): string[] {
  const words = sentence.split(/\s+/).filter(Boolean);
  const parts: string[] = [];
  let wordBuf = "";
  for (const word of words) {
    if (estimateTokens(word) > TARGET_TEXT_TOKENS) {
      // Its own pieces: gluing one to a neighbour would put a space inside the long string.
      if (wordBuf) {
        parts.push(wordBuf);
        wordBuf = "";
      }
      parts.push(...hardSplit(word));
      continue;
    }
    const next = wordBuf ? `${wordBuf} ${word}` : word;
    if (estimateTokens(next) > TARGET_TEXT_TOKENS && wordBuf) {
      parts.push(wordBuf);
      wordBuf = word;
    } else {
      wordBuf = next;
    }
  }
  if (wordBuf) {
    parts.push(wordBuf);
  }
  return parts;
}

export function splitLongParagraph(text: string): string[] {
  if (estimateTokens(text) <= TARGET_TEXT_TOKENS) {
    return [text];
  }

  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const parts: string[] = [];
  let current = "";

  for (const sentence of sentences) {
    if (estimateTokens(sentence) > TARGET_TEXT_TOKENS) {
      if (current) {
        parts.push(current);
        current = "";
      }
      parts.push(...splitLongSentence(sentence));
      continue;
    }

    const next = current ? `${current} ${sentence}` : sentence;
    if (estimateTokens(next) > TARGET_TEXT_TOKENS && current) {
      parts.push(current);
      current = sentence;
    } else {
      current = next;
    }
  }

  if (current) {
    parts.push(current);
  }
  return parts;
}

export function extractOverlapTail(text: string): string {
  const maxChars = OVERLAP_TOKENS * 4;
  if (text.length <= maxChars) {
    return text;
  }
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  let tail = "";
  for (let i = sentences.length - 1; i >= 0; i--) {
    const s = sentences[i] ?? "";
    const candidate = tail ? `${s} ${tail}` : s;
    if (candidate.length > maxChars) {
      break;
    }
    tail = candidate;
  }
  if (tail.length > 0) {
    return tail;
  }
  const slice = text.slice(-maxChars);
  const firstSpace = slice.indexOf(" ");
  return firstSpace > 0 ? slice.slice(firstSpace + 1).trim() : slice.trim();
}

export function splitTableIntoParts(tableMarkdown: string, caption: string | null): string[] {
  const rows = tableMarkdown.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (rows.length === 0) {
    return [];
  }

  const prefixBlock = caption ? `${caption}\n${tableMarkdown}` : tableMarkdown;
  if (estimateTokens(prefixBlock) <= MAX_TABLE_TOKENS) {
    return [prefixBlock];
  }

  const headerCount = rows.length >= 2 && isTableSeparatorLine(rows[1] ?? "") ? 2 : 1;
  const headerLines = rows.slice(0, headerCount);
  const bodyRows = rows.slice(headerCount);
  if (bodyRows.length === 0) {
    return [prefixBlock];
  }

  const headerPrefix = [...(caption ? [caption] : []), ...headerLines].join("\n");
  const parts: string[] = [];
  let currentRows: string[] = [];

  for (const row of bodyRows) {
    const candidate = [headerPrefix, ...currentRows, row].join("\n");
    if (estimateTokens(candidate) > MAX_TABLE_TOKENS && currentRows.length > 0) {
      parts.push([headerPrefix, ...currentRows].join("\n"));
      currentRows = [row];
    } else {
      currentRows.push(row);
    }
  }

  if (currentRows.length > 0) {
    parts.push([headerPrefix, ...currentRows].join("\n"));
  }
  return parts;
}
