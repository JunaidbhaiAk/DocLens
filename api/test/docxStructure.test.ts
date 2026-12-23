import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { mockTranscribePage } = vi.hoisted(() => ({ mockTranscribePage: vi.fn() }));

vi.mock("../src/lib/llm.js", () => ({
  transcribePage: mockTranscribePage,
  isDailyQuotaError: vi.fn(() => false),
}));

import { chunkDocument } from "../src/ingestion/chunker.js";
import { partLines } from "../src/ingestion/docxHeaderFooter.js";
import { expandTableSpans, normalizeDocxHtmlTables } from "../src/ingestion/docxTables.js";
import { numberDocumentXml } from "../src/ingestion/docxNumberDocument.js";
import { createNumberer, formatNumber, readNumberingDefs } from "../src/ingestion/docxNumbering.js";
import { parseDocx } from "../src/ingestion/parseDocx.js";
import {
  NUMPAGES_FIELD_SIMPLE,
  PAGE_FIELD_COMPLEX,
  W_NS,
  abstractNum,
  buildDocxPackage,
  lvl,
  np,
  num,
  p,
  paragraphStyle,
  startOverride,
  table,
  type DocxPackage,
} from "./fixtures/docxStructure.js";

let dir = "";
let counter = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "doclens-docx-structure-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function parse(pkg: DocxPackage) {
  const path = join(dir, `f${++counter}.docx`);
  await writeFile(path, await buildDocxPackage(pkg));
  const parsed = await parseDocx(await readFile(path));
  const markdown = parsed.pages[0]?.markdown ?? "";
  const chunks = chunkDocument({ title: "Test", pages: parsed.pages });
  return { markdown, chunks, all: chunks.map((c) => c.content).join("\n") };
}

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe("TECH-07 F9: Word headers and footers", () => {
  const header = p("Northwind Supplies Ltd, Company No. 0123");
  const footer = p("Ref: NW-2024-17") + `<w:p>${PAGE_FIELD_COMPLEX}</w:p>`;

  it("puts header text above the body and footer text below, once each, with no page number", async () => {
    const { markdown, all } = await parse({
      body: p("Dear customer,") + p("Your order has shipped."),
      // the same header in the first, even and default slots, and a page number in each footer
      headers: [header, header],
      footers: [footer, footer + p("Page 3 of 12") + `<w:p>${NUMPAGES_FIELD_SIMPLE}</w:p>`],
    });

    expect(count(all, "Northwind Supplies Ltd, Company No. 0123")).toBe(1);
    expect(count(all, "Ref: NW-2024-17")).toBe(1);
    expect(markdown.indexOf("Northwind")).toBeLessThan(markdown.indexOf("Dear customer"));
    expect(markdown.indexOf("Ref: NW-2024-17")).toBeGreaterThan(markdown.indexOf("Your order has shipped"));
    // the page-number field results ("7", "12") and the typed "Page 3 of 12" are not content
    expect(markdown.split("\n").filter((l) => /^(7|12|Page 3 of 12)$/.test(l.trim()))).toEqual([]);
    expect(all).not.toMatch(/Page 3 of 12/);
    expect(markdown).not.toMatch(/(^|\n)7(\n|$)/);
  });

  it("is unchanged for a document with no header or footer", async () => {
    const { markdown } = await parse({ body: p("Only body text.") });
    expect(markdown).toBe("Only body text.");
  });

  it("keeps header text that sits in a text box, tab-separated cells and escaped characters", () => {
    const lines = partLines(
      '<w:p><w:r><w:t>Acme &amp; Sons</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>Leeds</w:t></w:r>' +
        "<w:r><w:txbxContent><w:p><w:r><w:t>Claims 0800 555 0199</w:t></w:r></w:p></w:txbxContent></w:r>" +
        "<w:r><w:t> (UK)</w:t></w:r></w:p>",
    );
    expect(lines).toEqual(["Acme & Sons Leeds", "Claims 0800 555 0199", "(UK)"]);
  });

  it("drops page-number lines but keeps a number inside a real line", () => {
    expect(partLines(p("3") + p("Page 4") + p("- 5 -") + p("3 / 12") + p("Invoice 2024-17"))).toEqual([
      "Invoice 2024-17",
    ]);
  });
});

describe("TECH-07 F10: merged table cells", () => {
  it("repeats a colspan and a rowspan value so every row has the full column count", async () => {
    const { markdown } = await parse({
      body: table([
        ["Plan", "Limit", "Excess"],
        [{ text: "Gold", vMerge: "restart" }, "50,000", "250"],
        [{ text: "", vMerge: "continue" }, "75,000", "500"],
        [{ text: "Silver (all limits)", gridSpan: 2 }, "900"],
      ]),
    });

    const rows = markdown.split("\n").filter((line) => line.startsWith("|"));
    expect(rows).toEqual([
      "| Plan | Limit | Excess |",
      "| --- | --- | --- |",
      "| Gold | 50,000 | 250 |",
      "| Gold | 75,000 | 500 |",
      "| Silver (all limits) | Silver (all limits) | 900 |",
    ]);
    // 900 is under Excess, not Limit
    const cells = (row: string | undefined) => (row ?? "").split("|").slice(1, -1).map((c) => c.trim());
    expect(cells(rows[0])[2]).toBe("Excess");
    expect(cells(rows[4])[2]).toBe("900");
    expect(new Set(rows.map((r) => cells(r).length))).toEqual(new Set([3]));
  });

  it("handles a spanning header, a rowspan reaching the last row and ragged rows", () => {
    const html =
      "<table>" +
      '<tr><td rowspan="2">Region</td><td colspan="2">2024</td></tr>' +
      "<tr><td>Q1</td><td>Q2</td></tr>" +
      '<tr><td rowspan="2">North</td><td>10</td><td>11</td></tr>' +
      "<tr><td>12</td></tr>" +
      "</table>";
    expect(normalizeDocxHtmlTables(html)).toBe(
      "<table><thead><tr><th>Region</th><th>2024</th><th>2024</th></tr></thead>" +
        "<tr><td>Region</td><td>Q1</td><td>Q2</td></tr>" +
        "<tr><td>North</td><td>10</td><td>11</td></tr>" +
        "<tr><td>North</td><td>12</td><td></td></tr></table>",
    );
  });

  it("leaves a plain table as it was and leaves nested tables alone", () => {
    const plain = "<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>";
    expect(normalizeDocxHtmlTables(plain)).toBe(
      "<table><thead><tr><th>A</th><th>B</th></tr></thead><tr><td>1</td><td>2</td></tr></table>",
    );
    const nested = '<table><tr><td colspan="2"><table><tr><td>x</td></tr></table></td></tr></table>';
    expect(expandTableSpans(nested)).toBe(nested);
  });
});

describe("TECH-07 F11: Word auto-numbering", () => {
  const numbering =
    // list 0: "1." / "1.1." / "(a)"
    abstractNum(0, [lvl(0, "decimal", "%1."), lvl(1, "decimal", "%1.%2."), lvl(2, "lowerLetter", "(%3)")]) +
    // list 1: bullets
    abstractNum(1, [lvl(0, "bullet", "\u2022", "", null)]) +
    num(1, 0) +
    num(2, 1) +
    num(3, 0, startOverride(0, 1)) + // "restart numbering" in Word: same definition, start over
    num(4, 0); // same definition, no override: continues list 1
  const styles =
    paragraphStyle("Heading1", "heading 1") +
    // clause text styled as level 2 of list 1 through the style, with no numPr in the paragraph
    paragraphStyle("Clause", "Clause", '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr>');
  const heading = (numId: number, text: string) => np(numId, 0, text, '<w:pStyle w:val="Heading1"/>');

  const body =
    heading(1, "Definitions") +
    np(1, 1, "Deposit means the sum of 1,800 pounds.") +
    np(1, 1, "Term means twelve months from the start date.") +
    heading(1, "Termination") +
    np(1, 1, "Either party may end this agreement with 60 days notice.") +
    np(1, 2, "by writing to the other party;") +
    np(1, 2, "by email to the notice address.") +
    np(1, 1, "Early exit costs one month of rent.") +
    np(1, 2, "payable within seven days.") +
    p("Fees are due on the first of the month.", '<w:pStyle w:val="Clause"/>') +
    np(2, 0, "Bring photo identification") +
    np(2, 0, "Bring the signed form") +
    heading(4, "Schedules") +
    np(3, 0, "Restarted list item") +
    np(99, 0, "Orphan paragraph with an unknown list");

  async function numbered() {
    return parse({ body, numbering, styles });
  }

  it("writes the numbers Word shows: headings 1. 2., clauses 2.1., sub-clauses (a), restart after a shallower item", async () => {
    const { markdown } = await numbered();
    const lines = markdown.split("\n").filter((l) => l.trim());
    expect(lines).toEqual([
      "# 1. Definitions",
      "1.1. Deposit means the sum of 1,800 pounds.",
      "1.2. Term means twelve months from the start date.",
      "# 2. Termination",
      "2.1. Either party may end this agreement with 60 days notice.",
      "(a) by writing to the other party;",
      "(b) by email to the notice address.",
      "2.2. Early exit costs one month of rent.",
      "(a) payable within seven days.",
      "2.3. Fees are due on the first of the month.",
      expect.stringMatching(/^[*-]\s+Bring photo identification$/),
      expect.stringMatching(/^[*-]\s+Bring the signed form$/),
      // a second w:num on the same definition continues the sequence: 3., not 1.
      "# 3. Schedules",
      // a start override restarts it
      "1\\. Restarted list item", // turndown escapes it so Markdown keeps "1." as text
      "Orphan paragraph with an unknown list",
    ]);
  });

  it("puts 2.1 and (a) in the chunk text so 'what does clause 2.1 say' can match", async () => {
    const { all } = await numbered();
    expect(all).toContain("2.1. Either party may end this agreement with 60 days notice.");
    expect(all).toContain("(a) by writing to the other party;");
  });

  it("leaves a paragraph with an unresolvable numId and every bullet exactly as before", async () => {
    const { markdown } = await numbered();
    expect(markdown).toContain("\nOrphan paragraph with an unknown list");
    expect(markdown).not.toMatch(/\d\.?\s*Orphan/);
    expect(markdown).not.toMatch(/[\u2022]\s*Bring|\d\.\s*Bring/);
  });

  it("changes nothing without numbering definitions, and falls back when a level has no start", async () => {
    const plain = await parse({ body: p("No lists here.") });
    expect(plain.markdown).toBe("No lists here.");
    const noStart = await parse({
      body: np(1, 0, "Unknown start"),
      numbering: abstractNum(0, [lvl(0, "decimal", "%1.", "", null)]) + num(1, 0),
    });
    // untouched: mammoth's own list item, with no label of ours in front of the text
    expect(noStart.markdown).toBe("1.  Unknown start");
  });

  it("ignores numbering kept only as old formatting in a tracked change, and writes inside the real pPr", () => {
    const defs = readNumberingDefs(
      `<w:numbering ${W_NS}>${abstractNum(0, [lvl(0, "decimal", "%1.")])}${num(1, 0)}</w:numbering>`,
      "",
    );
    const oldFormatting = '<w:pPrChange w:id="1"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:pPrChange>';
    const unnumbered = `<w:p><w:pPr>${oldFormatting}</w:pPr><w:r><w:t>Was a list item once</w:t></w:r></w:p>`;
    expect(numberDocumentXml(unnumbered, defs)).toBe(unnumbered);

    const numbered = `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>${oldFormatting}</w:pPr><w:r><w:t>Real item</w:t></w:r></w:p>`;
    const out = numberDocumentXml(numbered, defs);
    expect(out.indexOf("1. </w:t>")).toBeGreaterThan(out.indexOf("</w:pPr>"));
    expect(out).toContain(`${oldFormatting}</w:pPr><w:r><w:t xml:space="preserve">1. </w:t></w:r><w:r><w:t>Real item`);
  });

  it("follows a list that only links to a numbering style", async () => {
    const { markdown } = await parse({
      body: np(2, 0, "First linked clause") + np(2, 0, "Second linked clause"),
      numbering:
        abstractNum(0, [lvl(0, "decimal", "%1.")], '<w:styleLink w:val="ClauseList"/>') +
        abstractNum(1, [], '<w:numStyleLink w:val="ClauseList"/>') +
        num(1, 0) +
        num(2, 1),
      styles: paragraphStyle("ClauseList", "Clause List", '<w:numPr><w:numId w:val="1"/></w:numPr>'),
    });
    expect(markdown.split("\n").filter((l) => l.trim())).toEqual(["1\\. First linked clause", "2\\. Second linked clause"]);
  });

  it("formats letters, roman numerals and zero-padded numbers like Word", () => {
    expect([1, 26, 27, 28].map((n) => formatNumber(n, "lowerLetter"))).toEqual(["a", "z", "aa", "bb"]);
    expect([4, 9, 14, 1994].map((n) => formatNumber(n, "lowerRoman"))).toEqual(["iv", "ix", "xiv", "mcmxciv"]);
    expect(formatNumber(3, "upperRoman")).toBe("III");
    expect(formatNumber(7, "decimalZero")).toBe("07");
    expect(formatNumber(4, "cardinalText")).toBeNull();
    expect(formatNumber(4000, "lowerRoman")).toBeNull();
  });

  it("renders legal-numbering and multi-level templates through the numberer", () => {
    const defs = readNumberingDefs(
      `<w:numbering ${W_NS}>${abstractNum(0, [
        lvl(0, "upperRoman", "Article %1"),
        lvl(1, "decimal", "%1.%2", "<w:isLgl/>"),
      ])}${num(1, 0)}</w:numbering>`,
      "",
    );
    const next = createNumberer(defs);
    const labels = [next("1", 0), next("1", 1), next("1", 1), next("1", 0), next("1", 1)];
    // w:isLgl prints the referenced Article number as a plain decimal in the sub-clauses
    expect(labels).toEqual(
      ["Article I", "1.1", "1.2", "Article II", "2.1"].map((label) => ({ kind: "label", label })),
    );
  });
});
