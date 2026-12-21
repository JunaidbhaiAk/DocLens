import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { parseDocx } from "../src/ingestion/parseDocx.js";
import {
  NUMPAGES_FIELD_SIMPLE,
  PAGE_FIELD_COMPLEX,
  buildDocxPackage,
  p,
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
  const parsed = await parseDocx(path);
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
