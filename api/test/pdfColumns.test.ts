import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/llm.js", () => ({
  transcribePage: vi.fn(async () => {
    throw new Error("vision must not run for these pages");
  }),
  isDailyQuotaError: vi.fn(() => false),
}));

import { findGutter } from "../src/ingestion/pdfColumns.js";
import { groupItemsIntoLines } from "../src/ingestion/pdfLines.js";
import { parsePdf } from "../src/ingestion/parsePdf.js";
import {
  LEFT_COLUMN,
  RIGHT_COLUMN,
  invoicePdf,
  keyValuePdf,
  longKeyValuePdf,
  sidebarPdf,
  singleColumnPdf,
  twoColumnPdf,
} from "./fixtures/makeColumnsSample.js";

const FOOTER = "Confidential: do not copy or distribute this agreement without written permission";
let dir = "";
let counter = 0;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "doclens-columns-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function read(pdf: Buffer): Promise<string[]> {
  const path = join(dir, `p${++counter}.pdf`);
  await writeFile(path, pdf);
  const parsed = await parsePdf(await readFile(path));
  return (parsed.pages[0]?.markdown ?? "").split("\n");
}

describe("TECH-07 F5: two-column prose is read column by column", () => {
  it("reads the whole left column, then the whole right column", async () => {
    expect(await read(await twoColumnPdf())).toEqual([...LEFT_COLUMN, ...RIGHT_COLUMN]);
  });

  it("keeps a full-width title above the columns and a full-width footer below them", async () => {
    const lines = await read(await twoColumnPdf({ title: "Tenancy Terms", footer: FOOTER }));
    expect(lines).toEqual(["## Tenancy Terms", ...LEFT_COLUMN, ...RIGHT_COLUMN, FOOTER]);
  });

  it("reads each stretch between full-width lines as left then right", async () => {
    const heading = "Part Two: Deposits, Rent and Notice Periods Explained";
    const lines = await read(await twoColumnPdf({ middleHeading: heading }));
    expect(lines).toEqual([
      ...LEFT_COLUMN.slice(0, 4),
      ...RIGHT_COLUMN.slice(0, 4),
      `## ${heading}`,
      ...LEFT_COLUMN.slice(4),
      ...RIGHT_COLUMN.slice(4),
    ]);
  });
});

describe("TECH-07 F5: layouts that are not two columns of prose are unchanged", () => {
  it("an invoice (long descriptions, short amounts far right) keeps each amount on its line", async () => {
    const lines = await read(await invoicePdf());
    expect(lines).toEqual([
      "## INVOICE 20931",
      ...Array.from({ length: 8 }, (_, i) => `Item ${i + 1} ergonomic office chair with arms GBP ${(i + 1) * 120}.00`),
      "Total ........ 4,512.80",
    ]);
  });

  it("a label/value form keeps each value on its label's line", async () => {
    const lines = await read(await keyValuePdf());
    expect(lines).toEqual([
      "Name: Jane Roe",
      "Address: 12 Quay Street, Leeds LS1 4AB",
      "Phone: 0113 496 0000",
      "Email: jane@example.com",
      "Date of birth: 03 March 1985",
      "Policy number: PN-884213-AB",
      "Start date: 1 April 2024",
      "Premium: GBP 45.20 monthly",
    ]);
  });

  it("a form with long labels and long values keeps each value on its label's line", async () => {
    const lines = await read(await longKeyValuePdf());
    expect(lines).toEqual(
      Array.from({ length: 8 }, (_, i) => `Registered office address of the party ${i + 1} Unit ${i + 1} Quay Street Business Park, Leeds`),
    );
  });

  it("a single column is unchanged", async () => {
    const lines = await read(await singleColumnPdf());
    expect(lines).toEqual(
      Array.from({ length: 20 }, (_, i) => `Line ${i + 1}: the tenant must give ninety days written notice before leaving`),
    );
  });

  it("a short sidebar beside a main column is unchanged", async () => {
    const lines = await read(await sidebarPdf());
    expect(lines[0]).toBe("Skills Experience line 1: built and shipped features for clients");
    expect(lines[3]).toBe("PostgreSQL Experience line 4: built and shipped features for clients");
  });
});

describe("TECH-07 F5: gutter detection", () => {
  const item = (str: string, x: number, y: number, width: number) => ({ str, x, y, width, height: 10 });
  const page = { left: 0, width: 600, medianHeight: 10, medianCharWidth: 5 };
  const rowsOf = (items: ReturnType<typeof item>[]) => groupItemsIntoLines(items, 10);

  it("finds a free band in the middle and none when text crosses it on most lines", () => {
    const columns = Array.from({ length: 14 }, (_, i) => [item("left", 40, 700 - i * 12, 200), item("right", 340, 700 - i * 12, 200)]).flat();
    const gutter = findGutter(rowsOf(columns), page);
    expect(gutter).not.toBeNull();
    expect(gutter?.from).toBeGreaterThanOrEqual(240);
    expect(gutter?.to).toBeLessThanOrEqual(341);

    const crossing = Array.from({ length: 14 }, (_, i) => item("full width line", 40, 700 - i * 12, 500));
    expect(findGutter(rowsOf(crossing), page)).toBeNull();
  });

  it("ignores a band narrower than two character widths", () => {
    const pair = (gap: number) =>
      Array.from({ length: 14 }, (_, i) => [item("a", 40, 700 - i * 12, 256), item("b", 296 + gap, 700 - i * 12, 200)]).flat();
    expect(findGutter(rowsOf(pair(4)), page)).toBeNull(); // 4 < 2 x 5
    expect(findGutter(rowsOf(pair(12)), page)).not.toBeNull();
  });
});
