import { readFile } from "node:fs/promises";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { env } from "../env.js";
import { imageCoverage } from "./imageCoverage.js";
import { annotationItems, type PositionedItem } from "./pdfAnnotations.js";
import {
  countNonSpace,
  MIN_TEXT_CHARS,
  readVisionPages,
  type VisionCandidate,
  type VisionReason,
} from "./pdfVision.js";
import { IngestionError, type ParsedDocument, type ParsedPage } from "./types.js";

const UNREAD_MESSAGE = "Scanned pages couldn't be read right now. Please try again later.";

export interface ParsePdfOptions {
  /** Last background attempt: finish with what was read instead of asking for a retry. */
  finalAttempt?: boolean;
}

interface ExtractedLine {
  y: number;
  text: string;
  maxHeight: number;
  items: PositionedItem[];
}

function median(values: number[], fallback: number): number {
  if (values.length === 0) {
    return fallback;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted[mid] ?? fallback;
}

function groupItemsIntoLines(items: PositionedItem[], medianHeight: number): ExtractedLine[] {
  const tolerance = Math.max(2, medianHeight * 0.45);
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PositionedItem[][] = [];

  for (const item of sorted) {
    const currentRow = rows[rows.length - 1];
    const anchor = currentRow?.[0];
    if (!currentRow || !anchor || Math.abs(anchor.y - item.y) > tolerance) {
      rows.push([item]);
    } else {
      currentRow.push(item);
    }
  }

  return rows.map((row) => {
    const ordered = [...row].sort((a, b) => a.x - b.x);
    let text = "";
    let prevEnd = 0;
    let maxHeight = 0;

    for (const item of ordered) {
      if (text.length > 0 && item.x - prevEnd > Math.max(2, item.height * 0.25)) {
        text += " ";
      }
      text += item.str;
      prevEnd = item.x + item.width;
      if (item.height > maxHeight) {
        maxHeight = item.height;
      }
    }

    return {
      y: ordered[0]?.y ?? 0,
      text: text.replace(/\s+/g, " ").trim(),
      maxHeight,
      items: ordered,
    };
  });
}

function classifyPage(
  lines: ExtractedLine[],
  medianCharWidth: number,
  markdownText: string,
): VisionReason | null {
  if (countNonSpace(markdownText) < MIN_TEXT_CHARS) {
    return "noText";
  }

  let gappedLines = 0;
  let totalTokens = 0;
  let numericTokens = 0;

  for (const line of lines) {
    let largeGaps = 0;
    for (let i = 1; i < line.items.length; i++) {
      const prev = line.items[i - 1];
      const curr = line.items[i];
      if (prev && curr && curr.x - (prev.x + prev.width) > medianCharWidth * 2) {
        largeGaps++;
      }
    }
    if (line.items.length >= 3 && largeGaps >= 2) {
      gappedLines++;
    }

    const tokens = line.text.split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      totalTokens++;
      if (/^[$€£¥+-]?\d[\d,./%-]*$/.test(token)) {
        numericTokens++;
      }
    }
  }

  if (gappedLines >= 4 || (totalTokens >= 6 && numericTokens / totalTokens > 0.4)) {
    return "table";
  }
  return null;
}

function extractPageText(
  rawItems: unknown[],
  annotations: unknown[],
): { markdown: string; vision: VisionReason | null } {
  const items: PositionedItem[] = [];
  for (const raw of rawItems) {
    if (typeof raw !== "object" || raw === null || !("str" in raw)) {
      continue;
    }
    const candidate = raw as {
      str?: unknown;
      transform?: unknown;
      width?: unknown;
      height?: unknown;
    };
    const str = typeof candidate.str === "string" ? candidate.str : "";
    if (str.trim().length === 0) {
      continue;
    }
    const transform = Array.isArray(candidate.transform) ? candidate.transform : [];
    const x = typeof transform[4] === "number" ? transform[4] : 0;
    const y = typeof transform[5] === "number" ? transform[5] : 0;
    const scaleY = typeof transform[3] === "number" ? Math.abs(transform[3]) : 0;
    const height =
      typeof candidate.height === "number" && candidate.height > 0 ? candidate.height : scaleY || 12;
    const width = typeof candidate.width === "number" ? candidate.width : str.length * (height * 0.5);

    items.push({ str, x, y, width, height });
  }

  const medianHeight = median(
    items.map((item) => item.height),
    12,
  );
  // Filled form fields and free-text notes are not in the text layer: add them as text items.
  items.push(
    ...annotationItems(annotations, medianHeight, items.map((item) => item.str).join(" ")),
  );

  if (items.length === 0) {
    return { markdown: "", vision: "noText" };
  }

  const charWidths = items
    .filter((item) => item.str.trim().length > 0 && item.width > 0)
    .map((item) => item.width / item.str.length);
  const medianCharWidth = median(charWidths, medianHeight * 0.5);

  const lines = groupItemsIntoLines(items, medianHeight).filter((line) => line.text.length > 0);
  const markdownLines = lines.map((line) => {
    const isHeading =
      line.maxHeight >= medianHeight * 1.25 &&
      line.text.length <= 140 &&
      /[a-zA-Z\p{L}]/u.test(line.text);
    return isHeading ? `## ${line.text}` : line.text;
  });

  const markdown = markdownLines.join("\n").trim();
  return { markdown, vision: classifyPage(lines, medianCharWidth, markdown) };
}

export async function parsePdf(
  filePath: string,
  options: ParsePdfOptions = {},
): Promise<ParsedDocument> {
  const buffer = await readFile(filePath);
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    verbosity: 0,
  });

  let pdfDoc: Awaited<typeof loadingTask.promise>;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    const errName = err instanceof Error ? err.name : "";
    if (errName === "PasswordException") {
      throw new IngestionError(
        "PDF_ENCRYPTED",
        "This PDF is password-protected. Remove the password and upload again.",
      );
    }
    throw new IngestionError("PARSE_FAILED", "Could not read this PDF file.");
  }

  try {
    const totalPages = pdfDoc.numPages;
    if (totalPages > env.MAX_PAGES) {
      throw new IngestionError(
        "TOO_MANY_PAGES",
        `This PDF exceeds the ${env.MAX_PAGES}-page limit.`,
      );
    }

    const pages: ParsedPage[] = [];
    const visionCandidates: VisionCandidate[] = [];

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const annotations = await page.getAnnotations().catch(() => []);
      const extracted = extractPageText(textContent.items, annotations);
      pages.push({ page: pageNum, markdown: extracted.markdown });
      if (extracted.vision) {
        visionCandidates.push({ page: pageNum, reason: extracted.vision });
        continue;
      }
      // A little real text above a big scan passes the text rule, so also look at the images.
      // Skipped for pages already headed to vision: getOperatorList is the costly part.
      const { fnArray, argsArray } = await page.getOperatorList();
      if (imageCoverage(fnArray, argsArray, OPS, page.view) >= env.VISION_IMAGE_COVERAGE) {
        visionCandidates.push({ page: pageNum, reason: "image" });
      }
    }

    const vision = await readVisionPages(buffer, pages, visionCandidates);
    if (vision.unreadPages.length > 0) {
      // Pages with no text layer failed on both providers. An outage usually clears, so ask the
      // pipeline for another attempt; on the last one keep what was read, or fail honestly.
      if (vision.retryLater && !options.finalAttempt) {
        throw new IngestionError("VISION_UNAVAILABLE", UNREAD_MESSAGE);
      }
      if (!pages.some((p) => countNonSpace(p.markdown) >= MIN_TEXT_CHARS)) {
        throw new IngestionError("VISION_UNAVAILABLE", UNREAD_MESSAGE);
      }
    }

    return {
      pageCount: totalPages,
      pages,
      parseStats: {
        totalPages,
        visionPages: vision.visionPages,
        fallbackPages: vision.fallbackPages,
        imagePages: vision.imagePages,
        skippedVisionPages: vision.skippedVisionPages,
        unreadPages: vision.unreadPages,
        visionDurationMs: vision.durationMs,
        visionProviders: vision.visionProviders,
      },
    };
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}
