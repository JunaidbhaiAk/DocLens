import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { env } from "../env.js";
import { isDailyQuotaError, transcribePage } from "../lib/llm.js";
import { LONG_DOWN_MS, markDown, markDownForError, type Provider } from "../lib/providerHealth.js";
import { shouldFallback } from "../lib/retryPolicy.js";
import { imageCoverage } from "./imageCoverage.js";
import { annotationItems, type PositionedItem } from "./pdfAnnotations.js";
import { renderPdfPageToPng } from "./renderPage.js";
import { IngestionError, type ParsedDocument, type ParsedPage } from "./types.js";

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
): boolean {
  const nonSpaceChars = markdownText.replace(/\s+/g, "").length;
  if (nonSpaceChars < 20) {
    return true;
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

  if (gappedLines >= 4) {
    return true;
  }
  return totalTokens >= 6 && numericTokens / totalTokens > 0.4;
}

function extractPageText(
  rawItems: unknown[],
  annotations: unknown[],
):{ markdown: string; needsVision: boolean } {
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
    return { markdown: "", needsVision: true };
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
  const needsVision = classifyPage(lines, medianCharWidth, markdown);
  return { markdown, needsVision };
}

async function transcribeSinglePdfPage(
  srcPdf: PDFDocument,
  buffer: Buffer,
  pageIndex: number,
): Promise<{ text: string; provider: Provider }> {
  const singlePageDoc = await PDFDocument.create();
  const [copied] = await singlePageDoc.copyPages(srcPdf, [pageIndex]);
  if (!copied) {
    throw new Error("Missing page during extraction");
  }
  singlePageDoc.addPage(copied);
  const base64 = await singlePageDoc.saveAsBase64();
  // The PNG is rendered only if the NIM fallback runs (Gemini down or failed).
  return transcribePage({
    pdfBase64: base64,
    renderPng: () => renderPdfPageToPng(buffer, pageIndex),
  });
}

export async function parsePdf(filePath: string): Promise<ParsedDocument> {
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
    const visionCandidates: number[] = [];
    // Pages sent to vision only because a big image covers them (their text layer looked fine).
    const imageCandidates = new Set<number>();

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const annotations = await page.getAnnotations().catch(() => []);
      const extracted = extractPageText(textContent.items, annotations);
      pages.push({ page: pageNum, markdown: extracted.markdown });
      if (extracted.needsVision) {
        visionCandidates.push(pageNum);
        continue;
      }
      // A little real text above a big scan passes the text rule, so also look at the images.
      // Skipped for pages already headed to vision: getOperatorList is the costly part.
      const { fnArray, argsArray } = await page.getOperatorList();
      if (imageCoverage(fnArray, argsArray, OPS, page.view) >= env.VISION_IMAGE_COVERAGE) {
        visionCandidates.push(pageNum);
        imageCandidates.add(pageNum);
      }
    }

    const visionPages: number[] = [];
    const visionProviders = { gemini: 0, openai: 0 };
    const fallbackPages: number[] = [];
    const targets = visionCandidates.slice(0, env.MAX_VISION_PAGES);
    const visionStart = Date.now();

    if (targets.length > 0) {
      const srcPdf = await PDFDocument.load(buffer, { ignoreEncryption: true });
      const outcomes = new Map<number, boolean>();
      let cursor = 0;
      const concurrency = Math.min(3, targets.length);
      const workers = Array.from({ length: concurrency }, async () => {
        while (cursor < targets.length) {
          const pageNum = targets[cursor++];
          if (pageNum === undefined) continue;
          const pageEntry = pages[pageNum - 1];
          if (!pageEntry) continue;
          // transcribePage tries Gemini, then NIM vision, and skips a provider the breaker marks down.
          // If both fail the page keeps its text layer instead of failing the whole document.
          try {
            const result = await transcribeSinglePdfPage(srcPdf, buffer, pageNum - 1);
            pageEntry.markdown = result.text;
            visionProviders[result.provider]++;
            outcomes.set(pageNum, true);
          } catch (err) {
            if (isDailyQuotaError(err)) {
              markDown("gemini", LONG_DOWN_MS);
            } else if (shouldFallback(err)) {
              markDownForError("gemini", err);
            }
            outcomes.set(pageNum, false);
          }
        }
      });
      await Promise.all(workers);
      for (const pageNum of targets) {
        if (outcomes.get(pageNum) === true) {
          visionPages.push(pageNum);
        } else if (outcomes.get(pageNum) === false) {
          fallbackPages.push(pageNum);
        }
      }
    }
    const imagePages = targets.filter((pageNum) => imageCandidates.has(pageNum));
    const visionDurationMs = targets.length > 0 ? Date.now() - visionStart : 0;

    return {
      pageCount: totalPages,
      pages,
      parseStats: {
        totalPages,
        visionPages,
        fallbackPages,
        imagePages,
        visionDurationMs,
        visionProviders,
      },
    };
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}
