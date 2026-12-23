import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockTranscribePage } = vi.hoisted(() => ({ mockTranscribePage: vi.fn() }));

vi.mock("../src/lib/embeddings.js", async () => {
  const { fakeEmbedText, fakeEmbedAlt } = await import("./fakes.js");
  return {
    embedDocuments: vi.fn(async (texts: string[]) => ({
      primary: texts.map(fakeEmbedText),
      alt: texts.map(fakeEmbedAlt),
    })),
    embedQuery: vi.fn(async (text: string) => ({ column: "embedding" as const, vector: fakeEmbedText(text) })),
    l2Normalize: (vec: number[]) => vec,
  };
});

vi.mock("../src/lib/llm.js", () => ({
  generateOverview: vi.fn(async () => null),
  transcribePage: mockTranscribePage,
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { fillImagePlaceholders } from "../src/ingestion/docxImages.js";
import { parseDocx } from "../src/ingestion/parseDocx.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { prisma } from "../src/lib/prisma.js";
import { buildDocx, makeLargePng, makeLogoPng } from "./fixtures/docxBuilder.js";
import { resetDb, signupUser } from "./helpers.js";
import { TEST_FILES_DIR } from "./testFilesDir.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const TRANSCRIPT = "Warranty certificate. The warranty period is 36 months from purchase.";

async function writeDocx(name: string, buf: Buffer): Promise<string> {
  await mkdir(TEST_FILES_DIR, { recursive: true });
  const path = join(TEST_FILES_DIR, name);
  await writeFile(path, buf);
  return path;
}

const mutableEnv = env as unknown as { MAX_VISION_PAGES: number };
const origCap = env.MAX_VISION_PAGES;

describe("TECH-06 F1: images in Word files", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mutableEnv.MAX_VISION_PAGES = origCap;
    mockTranscribePage.mockResolvedValue({ text: TRANSCRIPT, provider: "gemini" });
  });

  afterAll(async () => {
    mutableEnv.MAX_VISION_PAGES = origCap;
    await resetDb();
    await prisma.$disconnect();
  });

  it("reads a large image through vision as a 1-page PDF and puts the text in place", async () => {
    const path = await writeDocx(
      "large.docx",
      buildDocx([{ text: "Intro paragraph." }, { image: 0 }, { text: "Closing paragraph." }], [
        { ext: "png", bytes: makeLargePng() },
      ]),
    );

    const parsed = await parseDocx(await readFile(path));

    expect(mockTranscribePage).toHaveBeenCalledTimes(1);
    const call = mockTranscribePage.mock.calls[0]?.[0] as { pdfBase64: string };
    expect(Buffer.from(call.pdfBase64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    const md = parsed.pages[0]?.markdown ?? "";
    expect(md).toBe(`Intro paragraph.\n\n${TRANSCRIPT}\n\nClosing paragraph.`);
    expect(md).not.toContain("DOCLENS");
    expect(md).not.toContain("data:image");
    expect(parsed.parseStats).toMatchObject({
      visionPages: [1],
      fallbackPages: [],
      skippedImages: 0,
      visionProviders: { gemini: 1, openai: 0 },
    });
  });

  it("skips a small logo: no vision call, no base64, text kept", async () => {
    const path = await writeDocx(
      "logo.docx",
      buildDocx([{ image: 0 }, { text: "Acme Corp terms of service." }], [
        { ext: "png", bytes: makeLogoPng() },
      ]),
    );

    const parsed = await parseDocx(await readFile(path));

    expect(mockTranscribePage).not.toHaveBeenCalled();
    expect(parsed.pages[0]?.markdown).toBe("Acme Corp terms of service.");
    expect(parsed.parseStats).toMatchObject({ visionPages: [], fallbackPages: [], skippedImages: 1 });
  });

  it("drops unsupported image types (GIF, EMF, SVG) without calling vision", async () => {
    const path = await writeDocx(
      "unsupported.docx",
      buildDocx(
        [{ image: 0 }, { image: 1 }, { image: 2 }, { text: "Body text stays." }],
        [
          { ext: "gif", bytes: Buffer.alloc(40_000, 1) },
          { ext: "emf", bytes: Buffer.alloc(40_000, 2) },
          { ext: "svg", bytes: Buffer.from("<svg/>") },
        ],
      ),
    );

    const parsed = await parseDocx(await readFile(path));

    expect(mockTranscribePage).not.toHaveBeenCalled();
    expect(parsed.pages[0]?.markdown).toBe("Body text stays.");
    expect(parsed.parseStats.skippedImages).toBe(3);
  });

  it("a failed image is removed and counted, and the text still parses", async () => {
    mockTranscribePage.mockRejectedValue(new Error("vision down"));
    const path = await writeDocx(
      "failed.docx",
      buildDocx([{ text: "Before." }, { image: 0 }, { text: "After." }], [{ ext: "png", bytes: makeLargePng() }]),
    );

    const parsed = await parseDocx(await readFile(path));

    expect(parsed.pages[0]?.markdown).toBe("Before.\n\nAfter.");
    expect(parsed.parseStats).toMatchObject({ visionPages: [], fallbackPages: [1] });
  });

  it("reads at most MAX_VISION_PAGES images, in document order", async () => {
    mutableEnv.MAX_VISION_PAGES = 1;
    mockTranscribePage.mockResolvedValue({ text: "FIRST IMAGE TEXT", provider: "openai" });
    const png = makeLargePng();
    const path = await writeDocx(
      "cap.docx",
      buildDocx([{ image: 0 }, { text: "Middle." }, { image: 1 }], [
        { ext: "png", bytes: png },
        { ext: "png", bytes: png },
      ]),
    );

    const parsed = await parseDocx(await readFile(path));

    expect(mockTranscribePage).toHaveBeenCalledTimes(1);
    expect(parsed.pages[0]?.markdown).toBe("FIRST IMAGE TEXT\n\nMiddle.");
    expect(parsed.parseStats).toMatchObject({
      visionPages: [1],
      skippedImages: 1,
      visionProviders: { gemini: 0, openai: 1 },
    });
  });

  it("fillImagePlaceholders flattens a transcription inside a table row", () => {
    const md = "| Item | Scan |\n| --- | --- |\n| Receipt | DOCLENS\\_IMAGE\\_1 |";
    const out = fillImagePlaceholders(md, new Map([[1, "Total 5\n| 7 |"]]));
    expect(out).toBe("| Item | Scan |\n| --- | --- |\n| Receipt | Total 5 \\| 7 \\| |");
  });

  async function uploadDocx(cookies: string[], buf: Buffer, name: string) {
    const upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", cookies)
      .attach("file", buf, { filename: name, contentType: DOCX_MIME });
    expect(upload.status).toBe(201);
    const versionId = upload.body.latestVersion.id as string;
    await runIngestionPipeline(versionId);
    const chunks = await prisma.chunk.findMany({ where: { versionId }, orderBy: { chunkIndex: "asc" } });
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    return { chunks, version };
  }

  it("upload: a DOCX with a large image is READY with the transcription and no base64 anywhere", async () => {
    const user = await signupUser("docx-img1@example.com");
    const buf = buildDocx([{ text: "Product sheet." }, { image: 0 }], [{ ext: "png", bytes: makeLargePng() }]);

    const { chunks, version } = await uploadDocx(user.cookies, buf, "sheet.docx");

    expect(version.status).toBe("READY");
    expect(chunks.some((c) => c.content.includes("warranty period is 36 months"))).toBe(true);
    for (const chunk of chunks) {
      expect(chunk.content).not.toContain("data:image");
      expect(chunk.embedText).not.toContain("data:image");
      expect(chunk.tokenCount).toBeLessThan(600);
    }
    expect(version.parseStats).toMatchObject({ visionPages: [1] });
  });

  it("upload: a DOCX with only a small logo is READY, makes no vision call and has no base64", async () => {
    const user = await signupUser("docx-img2@example.com");
    const buf = buildDocx([{ image: 0 }, { text: "Terms: payment within 30 days." }], [
      { ext: "png", bytes: makeLogoPng() },
    ]);

    const { chunks, version } = await uploadDocx(user.cookies, buf, "terms.docx");

    expect(version.status).toBe("READY");
    expect(mockTranscribePage).not.toHaveBeenCalled();
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.content).toBe("Terms: payment within 30 days.");
    for (const chunk of chunks) {
      expect(chunk.content).not.toContain("data:image");
      expect(chunk.embedText).not.toContain("data:image");
    }
  });
});
