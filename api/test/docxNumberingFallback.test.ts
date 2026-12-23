import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/llm.js", () => ({
  transcribePage: vi.fn(),
  isDailyQuotaError: vi.fn(() => false),
}));

// The numbering pass rewrites word/document.xml. Simulate a rewrite that JSZip accepts but mammoth
// cannot read: the upload must still succeed from the original file, never fail with PARSE_FAILED.
vi.mock("../src/ingestion/docxNumberDocument.js", () => ({
  applyDocxNumbering: vi.fn(async (zip: { file: (name: string, data: string) => void }) => {
    zip.file("word/document.xml", "<w:document><w:body><w:p>broken");
    return true;
  }),
}));

import { parseDocx } from "../src/ingestion/parseDocx.js";
import { buildDocx } from "./fixtures/docxBuilder.js";

let dir = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "doclens-docx-numfallback-"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("DOCX numbering pass failure", () => {
  it("falls back to the original document when the rewritten XML is unreadable", async () => {
    const path = join(dir, "plain.docx");
    await writeFile(path, buildDocx([{ text: "The tenant must give two months notice." }]));

    const parsed = await parseDocx(await readFile(path));
    expect(parsed.pages[0]?.markdown).toContain("two months notice");
  });
});
