// Table clean-up for mammoth's HTML, before turndown turns it into a Markdown pipe table.

interface Cell {
  tag: string;
  inner: string;
}

interface CarriedCell extends Cell {
  /** Rows still covered by a rowspan. */
  left: number;
}

const ROW = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
const CELL = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
// A merge wider than any real table is a damaged file, not a layout.
const MAX_SPAN = 100;

function span(attrs: string, name: "colspan" | "rowspan"): number {
  const value = new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, "i").exec(attrs)?.[1];
  return Math.min(MAX_SPAN, Math.max(1, value ? parseInt(value, 10) : 1));
}

/**
 * Cells of one row with every merge expanded: a colspan becomes repeated cells, and a rowspan
 * repeats the cell into the rows below (mammoth leaves those rows without it). The merged value is
 * kept in each covered cell, so a reader of one row still sees it.
 */
function expandRow(rowHtml: string, carried: Array<CarriedCell | undefined>): Cell[] {
  const cells: Cell[] = [];
  const takeCarried = () => {
    for (let held = carried[cells.length]; held; held = carried[cells.length]) {
      cells.push({ tag: held.tag, inner: held.inner });
      held.left--;
      if (held.left <= 0) {
        carried[cells.length - 1] = undefined;
      }
    }
  };

  for (const match of rowHtml.matchAll(CELL)) {
    takeCarried();
    const tag = (match[1] ?? "td").toLowerCase();
    const attrs = match[2] ?? "";
    const inner = match[3] ?? "";
    const rowspan = span(attrs, "rowspan");
    for (let i = 0; i < span(attrs, "colspan"); i++) {
      if (rowspan > 1) {
        carried[cells.length] = { tag, inner, left: rowspan - 1 };
      }
      cells.push({ tag, inner });
    }
  }
  takeCarried();
  // A vertical merge at the right edge of a shorter row: fill up to it.
  const lastCarried = carried.reduce((last, held, i) => (held ? i : last), -1);
  while (cells.length <= lastCarried) {
    if (carried[cells.length]) {
      takeCarried();
    } else {
      cells.push({ tag: "td", inner: "" });
    }
  }
  return cells;
}

/** Expands colspan/rowspan and pads short rows so every row has the full column count. */
export function expandTableSpans(tableHtml: string): string {
  if ((tableHtml.match(/<table\b/gi) ?? []).length > 1) {
    return tableHtml; // nested tables: leave as mammoth wrote them
  }
  const carried: Array<CarriedCell | undefined> = [];
  const rows = Array.from(tableHtml.matchAll(ROW), (match) => expandRow(match[1] ?? "", carried));
  const width = Math.max(0, ...rows.map((row) => row.length));
  let index = 0;
  return tableHtml.replace(ROW, () => {
    const cells = rows[index++] ?? [];
    while (cells.length < width) {
      cells.push({ tag: cells[0]?.tag ?? "td", inner: "" });
    }
    return `<tr>${cells.map((cell) => `<${cell.tag}>${cell.inner}</${cell.tag}>`).join("")}</tr>`;
  });
}

export function normalizeDocxHtmlTables(html: string): string {
  return html.replace(/<table>[\s\S]*?<\/table>/gi, (tableHtml) => {
    const flatCells = tableHtml.replace(
      /<(td|th)([^>]*)>([\s\S]*?)<\/(td|th)>/gi,
      (_cell, tag: string, attrs: string, inner: string) => {
        const cleaned = inner
          .replace(/<\/p>\s*<p>/gi, " ")
          .replace(/<\/?p>/gi, "")
          .trim();
        return `<${tag}${attrs}>${cleaned}</${tag}>`;
      },
    );
    const expanded = expandTableSpans(flatCells);

    if (/<thead[\s>]/i.test(expanded) || /<th[\s>]/i.test(expanded)) {
      return expanded;
    }

    return expanded.replace(
      /<tr>([\s\S]*?)<\/tr>/i,
      (_row, inner: string) =>
        `<thead><tr>${inner.replace(/<td(\b[^>]*)>/gi, "<th$1>").replace(/<\/td>/gi, "</th>")}</tr></thead>`,
    );
  });
}
