import { groupItemsIntoLines, type ExtractedLine } from "./pdfLines.js";

// Reading order for prose set in two columns (TECH-07 F5). Grouping items by y joins "LEFT text
// RIGHT text" across the gutter, so a sentence in one column is spliced into a sentence from the
// other. Pages that do not look like two columns of prose are never touched: invoices, forms and
// label/value layouts have short text on one side, and that is what the guards below test.

export interface PageGeometry {
  /** Left edge and width of the page in text coordinates. */
  left: number;
  width: number;
  medianHeight: number;
  medianCharWidth: number;
}

const GUTTER_MIN_CHARS = 2; // the gutter is at least this many median character widths wide
const GUTTER_ZONE_FROM = 0.3; // its centre lies between 30% and 70% of the page width
const GUTTER_ZONE_TO = 0.7;
const MAX_CROSSED_LINES = 0.15; // no text item crosses it on at least 85% of the lines
const MIN_SIDE_LINES = 6; // prose on both sides: this many lines each ...
const MIN_SIDE_AVG_CHARS = 25; // ... averaging this many characters
const MIN_LOWERCASE_START = 0.4; // and flowing text: this share of lines start mid-sentence

interface Gutter {
  from: number;
  to: number;
}

/** The widest vertical band that text rarely crosses, near the middle of the page. */
export function findGutter(rows: ExtractedLine[], page: PageGeometry): Gutter | null {
  if (rows.length < MIN_SIDE_LINES || page.width <= 0) {
    return null;
  }
  const size = Math.ceil(page.width) + 2;
  // crossings[x] = how many rows have text over position x (built as a difference array).
  const crossings = new Array<number>(size + 1).fill(0);
  const add = (at: number, delta: number) => {
    const index = Math.min(size, Math.max(0, at));
    crossings[index] = (crossings[index] ?? 0) + delta;
  };
  for (const row of rows) {
    // Merge overlapping items so a row counts once per position.
    const spans = row.items
      .map((item) => [item.x - page.left, item.x - page.left + item.width] as const)
      .sort((p, q) => p[0] - q[0]);
    let current: [number, number] | null = null;
    for (const [from, to] of spans) {
      if (current && from <= current[1]) {
        current[1] = Math.max(current[1], to);
        continue;
      }
      if (current) {
        add(Math.floor(current[0]), 1);
        add(Math.ceil(current[1]) + 1, -1);
      }
      current = [from, to];
    }
    if (current) {
      add(Math.floor(current[0]), 1);
      add(Math.ceil(current[1]) + 1, -1);
    }
  }

  const minWidth = GUTTER_MIN_CHARS * page.medianCharWidth;
  const limit = MAX_CROSSED_LINES * rows.length;
  const runs: Gutter[] = [];
  let running = 0;
  let runStart = -1;
  for (let x = 0; x <= size; x++) {
    running += crossings[x] ?? 0;
    const free = running <= limit && x < size;
    if (free && runStart < 0) {
      runStart = x;
    } else if (!free && runStart >= 0) {
      const centre = (runStart + x) / 2 / page.width;
      if (x - runStart >= minWidth && centre >= GUTTER_ZONE_FROM && centre <= GUTTER_ZONE_TO) {
        runs.push({ from: page.left + runStart, to: page.left + x });
      }
      runStart = -1;
    }
  }
  return runs.reduce<Gutter | null>((best, run) => (!best || run.to - run.from > best.to - best.from ? run : best), null);
}

/**
 * A line spans the gutter when text covers its middle, or the space around the middle is too
 * narrow to be a gutter (a heading set in words). A line with text on one side only, or with a
 * real gap there, does not.
 */
function rowSpans(row: ExtractedLine, middle: number, minGap: number): boolean {
  let gapStart = Number.NEGATIVE_INFINITY;
  for (const item of row.items) {
    if (item.x + item.width <= middle) {
      gapStart = Math.max(gapStart, item.x + item.width);
    } else if (item.x < middle) {
      return true; // the item covers the middle
    } else {
      return item.x - gapStart < minGap; // first item right of the middle
    }
  }
  return false;
}

interface Side {
  lines: number;
  chars: number;
  /** Lines starting with a cased letter, and how many of those start in lower case. */
  cased: number;
  lower: number;
}

const newSide = (): Side => ({ lines: 0, chars: 0, cased: 0, lower: 0 });

function tally(side: Side, text: string): void {
  side.lines++;
  side.chars += text.length;
  const first = text.charAt(0);
  if (first.toLowerCase() !== first.toUpperCase()) {
    side.cased++;
    if (first === first.toLowerCase()) side.lower++;
  }
}

/**
 * Text that flows breaks lines mid-sentence, so many of its lines start in lower case. Rows of a
 * form or a table each start a new item (a label, a number, a name), almost always in capitals or
 * digits. Scripts without case give no signal and pass.
 */
function flowsLikeProse(side: Side): boolean {
  return side.cased < MIN_SIDE_LINES || side.lower / side.cased >= MIN_LOWERCASE_START;
}

/**
 * The page's lines in reading order (left column, then right column, in each stretch between
 * full-width lines), or null when the page is not two columns of prose. Lines that span the gutter
 * (titles, headings) keep their place between the stretches: above the columns they stay first,
 * below them they stay last.
 */
export function columnReadingOrder(rows: ExtractedLine[], page: PageGeometry): ExtractedLine[] | null {
  const gutter = findGutter(rows, page);
  if (!gutter) {
    return null;
  }
  const middle = (gutter.from + gutter.to) / 2;
  const ordered: ExtractedLine[] = [];
  const left = newSide();
  const right = newSide();
  let leftItems: ExtractedLine["items"] = [];
  let rightItems: ExtractedLine["items"] = [];

  const flush = () => {
    for (const [items, side] of [[leftItems, left], [rightItems, right]] as const) {
      for (const line of groupItemsIntoLines(items, page.medianHeight)) {
        if (line.text.length === 0) continue;
        ordered.push(line);
        tally(side, line.text);
      }
    }
    leftItems = [];
    rightItems = [];
  };

  for (const row of rows) {
    if (rowSpans(row, middle, GUTTER_MIN_CHARS * page.medianCharWidth)) {
      flush();
      ordered.push(row);
      continue;
    }
    for (const item of row.items) {
      (item.x + item.width / 2 < middle ? leftItems : rightItems).push(item);
    }
  }
  flush();

  const prose = (side: Side) =>
    side.lines >= MIN_SIDE_LINES && side.chars / side.lines >= MIN_SIDE_AVG_CHARS && flowsLikeProse(side);
  return prose(left) && prose(right) ? ordered : null;
}
