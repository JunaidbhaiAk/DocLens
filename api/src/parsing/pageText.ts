import { annotationItems, type PositionedItem } from "../ingestion/pdfAnnotations.js";
import { columnReadingOrder } from "../ingestion/pdfColumns.js";
import { groupItemsIntoLines, linesToMarkdown, median, type ExtractedLine } from "../ingestion/pdfLines.js";
import { countNonSpace, MIN_TEXT_CHARS, type VisionReason } from "../ingestion/types.js";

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

export function extractPageText(
  rawItems: unknown[],
  annotations: unknown[],
  pageView?: number[],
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
  let markdown = linesToMarkdown(lines, medianHeight);
  const vision = classifyPage(lines, medianCharWidth, markdown);
  if (vision === null) {
    // Prose in two columns reads left column, then right. Pages headed to vision are left alone.
    const textLeft = Math.min(...items.map((item) => item.x));
    const textRight = Math.max(...items.map((item) => item.x + item.width));
    const [viewLeft = textLeft, , viewRight = textRight] = pageView ?? [];
    const columns = columnReadingOrder(lines, {
      left: viewLeft,
      width: viewRight - viewLeft,
      medianHeight,
      medianCharWidth,
    });
    if (columns) {
      markdown = linesToMarkdown(columns, medianHeight);
    }
  }
  return { markdown, vision };
}
