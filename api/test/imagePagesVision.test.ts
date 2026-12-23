import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateContent } = vi.hoisted(() => ({ mockGenerateContent: vi.fn() }));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({
    models: { generateContent: mockGenerateContent },
  })),
}));

import { env } from "../src/env.js";
import { parsePdf } from "../src/ingestion/parsePdf.js";
import { resetProviderHealth } from "../src/lib/providerHealth.js";
import { TEST_FILES_DIR } from "./testFilesDir.js";

const MIXED_FIXTURE = fileURLToPath(new URL("./fixtures/mixed-text-image.pdf", import.meta.url));
const SCANNED_FIXTURE = fileURLToPath(new URL("./fixtures/scanned-sample.pdf", import.meta.url));
const EVAL_PDFS = ["benefits-handbook", "home-insurance-policy", "security-policy"].map((name) =>
  fileURLToPath(new URL(`../../eval/docs/${name}.pdf`, import.meta.url)),
);

const mutableEnv = env as unknown as Record<string, string | number>;
const keys = ["GEMINI_API_KEY", "OPENAI_API_KEY", "VISION_IMAGE_COVERAGE"];
const orig = Object.fromEntries(keys.map((key) => [key, mutableEnv[key]]));

async function writePdf(name: string, pdf: PDFDocument): Promise<string> {
  await mkdir(TEST_FILES_DIR, { recursive: true });
  const path = join(TEST_FILES_DIR, name);
  await writeFile(path, Buffer.from(await pdf.save()));
  return path;
}

// Enough real text that the text rule alone would never send the page to vision.
const BODY = [
  "This agreement is made between the landlord and the tenant for the premises described below.",
  "The tenant shall pay the monthly rent on the first day of each calendar month without demand.",
  "The landlord shall keep the structure and exterior of the premises in good repair at all times.",
];

async function textPdfWithImage(size: number): Promise<PDFDocument> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  BODY.forEach((line, i) => page.drawText(line, { x: 40, y: 780 - i * 20, size: 10, font }));
  if (size > 0) {
    const canvas = createCanvas(64, 64);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#336699";
    ctx.fillRect(0, 0, 64, 64);
    const png = await pdf.embedPng(canvas.toBuffer("image/png"));
    page.drawImage(png, { x: 40, y: 600, width: size, height: size });
  }
  return pdf;
}

describe("TECH-05: pages with large images go to vision", () => {
  beforeEach(() => {
    mockGenerateContent.mockReset();
    resetProviderHealth();
    // Vision runs through the mocked Gemini SDK; any NIM call would hit the stubbed fetch and fail.
    vi.stubGlobal("fetch", async () => new Response("denied", { status: 403 }));
    Object.assign(mutableEnv, { GEMINI_API_KEY: "gemini-test-key", OPENAI_API_KEY: "nvapi-test-key" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(() => {
    Object.assign(mutableEnv, orig);
  });

  it("fixture: under 300 KB with a real text layer of exactly the two text lines", async () => {
    expect((await readFile(MIXED_FIXTURE)).length).toBeLessThan(300 * 1024);
    // With no vision provider the page keeps its text layer, which shows what the layer holds.
    mutableEnv.GEMINI_API_KEY = "";
    mutableEnv.OPENAI_API_KEY = "";
    const parsed = await parsePdf(await readFile(MIXED_FIXTURE));
    expect(parsed.pages[0]?.markdown).toBe("Sample Scanned Copy:\nAcademic Year : 2012-2013");
  });

  it("classifies the mixed page as needing vision; the transcription replaces its Markdown", async () => {
    mockGenerateContent.mockResolvedValue({ text: "## Certificate\nIssued to Test Person" });

    const parsed = await parsePdf(await readFile(MIXED_FIXTURE));
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    expect(parsed.parseStats.visionPages).toEqual([1]);
    expect(parsed.parseStats.imagePages).toEqual([1]);
    expect(parsed.parseStats.fallbackPages).toEqual([]);
    expect(parsed.pages[0]?.markdown).toBe("## Certificate\nIssued to Test Person");
  });

  it("both providers failing keeps the text layer and still records the image reason", async () => {
    mockGenerateContent.mockRejectedValue(Object.assign(new Error("denied"), { status: 403 }));
    const parsed = await parsePdf(await readFile(MIXED_FIXTURE));
    expect(parsed.parseStats.fallbackPages).toEqual([1]);
    expect(parsed.parseStats.visionPages).toEqual([]);
    expect(parsed.parseStats.imagePages).toEqual([1]);
    expect(parsed.pages[0]?.markdown).toBe("Sample Scanned Copy:\nAcademic Year : 2012-2013");
  });

  it("regression: a text PDF with a small logo makes no vision call", async () => {
    const path = await writePdf("tech05-logo.pdf", await textPdfWithImage(48));
    const parsed = await parsePdf(await readFile(path));
    expect(mockGenerateContent).not.toHaveBeenCalled();
    expect(parsed.parseStats).toMatchObject({ visionPages: [], imagePages: [], fallbackPages: [] });
    expect(parsed.pages[0]?.markdown).toContain("This agreement is made");
  });

  it("regression: a text PDF with no images makes no vision call", async () => {
    const path = await writePdf("tech05-plain.pdf", await textPdfWithImage(0));
    const parsed = await parsePdf(await readFile(path));
    expect(mockGenerateContent).not.toHaveBeenCalled();
    expect(parsed.parseStats.imagePages).toEqual([]);
  });

  it("VISION_IMAGE_COVERAGE is the threshold", async () => {
    const path = await writePdf("tech05-threshold.pdf", await textPdfWithImage(200));
    mockGenerateContent.mockResolvedValue({ text: "vision" });
    // 200x200 pt on a 595x842 page covers about 0.08.
    mutableEnv.VISION_IMAGE_COVERAGE = 0.5;
    expect((await parsePdf(await readFile(path))).parseStats.imagePages).toEqual([]);
    mutableEnv.VISION_IMAGE_COVERAGE = 0.05;
    expect((await parsePdf(await readFile(path))).parseStats.imagePages).toEqual([1]);
  });

  it("scanned (no text layer) pages are not double-counted as image pages", async () => {
    mockGenerateContent.mockResolvedValue({ text: "scan" });
    const parsed = await parsePdf(await readFile(SCANNED_FIXTURE));
    expect(parsed.parseStats.visionPages).toEqual([1, 2]);
    expect(parsed.parseStats.imagePages).toEqual([]);
  });

  it("regression: eval text PDFs get no image-driven vision pages", async () => {
    mockGenerateContent.mockResolvedValue({ text: "vision" });
    for (const path of EVAL_PDFS) {
      const parsed = await parsePdf(await readFile(path));
      expect(parsed.parseStats.imagePages, path).toEqual([]);
    }
  });
});
