import type { PositionedItem } from "./pdfAnnotations.js";

export interface ExtractedLine {
  y: number;
  text: string;
  maxHeight: number;
  items: PositionedItem[];
}

export function median(values: number[], fallback: number): number {
  if (values.length === 0) {
    return fallback;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted[mid] ?? fallback;
}

export function groupItemsIntoLines(items: PositionedItem[], medianHeight: number): ExtractedLine[] {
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

/** One Markdown line per text line; a clearly larger, short line becomes a `##` heading. */
export function linesToMarkdown(lines: ExtractedLine[], medianHeight: number): string {
  return lines
    .map((line) => {
      const isHeading =
        line.maxHeight >= medianHeight * 1.25 &&
        line.text.length <= 140 &&
        /[a-zA-Z\p{L}]/u.test(line.text);
      return isHeading ? `## ${line.text}` : line.text;
    })
    .join("\n")
    .trim();
}
