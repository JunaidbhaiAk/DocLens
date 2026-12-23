import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import request from "supertest";
import { PDFDocument, StandardFonts } from "pdf-lib";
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
import { parsePdf } from "../src/ingestion/parsePdf.js";
import { orderVisionCandidates } from "../src/ingestion/pdfVision.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { AppError } from "../src/lib/errors.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";
import { TEST_FILES_DIR } from "./testFilesDir.js";

const UNREAD_MESSAGE = "Scanned pages couldn't be read right now. Please try again later.";
const mutableEnv = env as unknown as { MAX_VISION_PAGES: number; VISION_IMAGE_COVERAGE: number };
const origCap = env.MAX_VISION_PAGES;
const origCoverage = env.VISION_IMAGE_COVERAGE;

const PARAGRAPH = [
  "This agreement is made between the landlord and the tenant for the premises described below.",
  "The tenant shall pay the monthly rent on the first day of each calendar month without demand.",
];

/** Each entry is a page: "blank" (no text layer, a scan) or "text" (a real paragraph). */
async function buildPdf(pages: Array<"blank" | "text">): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const kind of pages) {
    const page = pdf.addPage([595, 842]);
    if (kind === "text") {
      PARAGRAPH.forEach((line, i) => page.drawText(line, { x: 40, y: 780 - i * 20, size: 10, font }));
    }
  }
  return Buffer.from(await pdf.save());
}

async function writePdf(name: string, buf: Buffer): Promise<string> {
  await mkdir(TEST_FILES_DIR, { recursive: true });
  const path = join(TEST_FILES_DIR, name);
  await writeFile(path, buf);
  return path;
}

const outage = () => new AppError(503, "AI_UNAVAILABLE", "down");

describe("TECH-06 F7: vision candidate priority", () => {
  it("orders no-text pages first, then table-like, then image pages, by page within each group", () => {
    const ordered = orderVisionCandidates([
      { page: 1, reason: "image" },
      { page: 2, reason: "table" },
      { page: 3, reason: "noText" },
      { page: 4, reason: "image" },
      { page: 5, reason: "noText" },
      { page: 6, reason: "table" },
    ]);
    expect(ordered.map((c) => c.page)).toEqual([3, 5, 2, 6, 1, 4]);
  });
});

describe("TECH-06 F6 + F7: unread scanned pages", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mutableEnv.MAX_VISION_PAGES = origCap;
    mutableEnv.VISION_IMAGE_COVERAGE = origCoverage;
    mockTranscribePage.mockResolvedValue({ text: "Scanned page text, long enough to read.", provider: "gemini" });
  });

  afterAll(async () => {
    mutableEnv.MAX_VISION_PAGES = origCap;
    mutableEnv.VISION_IMAGE_COVERAGE = origCoverage;
    await resetDb();
    await prisma.$disconnect();
  });

  it("F7: a 12-page scan reads 10 pages and records pages 11-12 as skipped", async () => {
    const path = await writePdf("scan12.pdf", await buildPdf(Array(12).fill("blank")));

    const parsed = await parsePdf(await readFile(path));

    expect(mockTranscribePage).toHaveBeenCalledTimes(10);
    expect(parsed.parseStats.visionPages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(parsed.parseStats.skippedVisionPages).toEqual([11, 12]);
    expect(parsed.parseStats.unreadPages).toEqual([]);
  });

  it("F7: with a cap of 1 the no-text page is read before an image-coverage page", async () => {
    mutableEnv.MAX_VISION_PAGES = 1;
    // Coverage 0 makes page 1 (a real text layer) an image-coverage candidate; page 2 is a blank scan.
    mutableEnv.VISION_IMAGE_COVERAGE = 0;
    const path = await writePdf("priority.pdf", await buildPdf(["text", "blank"]));

    const parsed = await parsePdf(await readFile(path));

    expect(parsed.parseStats.visionPages).toEqual([2]);
    expect(parsed.parseStats.skippedVisionPages).toEqual([1]);
  });

  it("F6: both providers fail on a scanned page before the last attempt -> retryable VISION_UNAVAILABLE", async () => {
    mockTranscribePage.mockRejectedValue(outage());
    const path = await writePdf("fail1.pdf", await buildPdf(["text", "blank"]));

    await expect(parsePdf(await readFile(path), { finalAttempt: false })).rejects.toMatchObject({
      name: "IngestionError",
      code: "VISION_UNAVAILABLE",
    });
  });

  it("F6: last attempt with other content finishes and records the unread page", async () => {
    mockTranscribePage.mockRejectedValue(outage());
    const path = await writePdf("fail2.pdf", await buildPdf(["text", "blank"]));

    const parsed = await parsePdf(await readFile(path), { finalAttempt: true });

    expect(parsed.parseStats.unreadPages).toEqual([2]);
    expect(parsed.parseStats.fallbackPages).toEqual([2]);
    expect(parsed.pages[0]?.markdown).toContain("This agreement is made");
  });

  it("F6: last attempt with nothing else readable fails with VISION_UNAVAILABLE, not NO_TEXT", async () => {
    mockTranscribePage.mockRejectedValue(outage());
    const path = await writePdf("fail3.pdf", await buildPdf(["blank", "blank"]));

    await expect(parsePdf(await readFile(path), { finalAttempt: true })).rejects.toMatchObject({
      code: "VISION_UNAVAILABLE",
      message: UNREAD_MESSAGE,
    });
  });

  it("F6: a text page whose vision failed keeps its text layer and is not 'unread'", async () => {
    mutableEnv.VISION_IMAGE_COVERAGE = 0;
    mockTranscribePage.mockRejectedValue(outage());
    const path = await writePdf("fail4.pdf", await buildPdf(["text"]));

    const parsed = await parsePdf(await readFile(path), { finalAttempt: false });

    expect(parsed.parseStats.fallbackPages).toEqual([1]);
    expect(parsed.parseStats.unreadPages).toEqual([]);
  });

  async function upload(cookies: string[], pdf: Buffer) {
    const res = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", cookies)
      .attach("file", pdf, { filename: "scan.pdf", contentType: "application/pdf" });
    expect(res.status).toBe(201);
    return { documentId: res.body.id as string, versionId: res.body.latestVersion.id as string };
  }

  it("pipeline: first attempt re-queues, the last attempt fails with the honest message", async () => {
    mockTranscribePage.mockRejectedValue(outage());
    const user = await signupUser("unread1@example.com");
    const { versionId } = await upload(user.cookies, await buildPdf(["blank"]));

    await runIngestionPipeline(versionId);
    const retry = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(retry.status).toBe("QUEUED");
    expect(retry.runAfter).not.toBeNull();
    expect(retry.errorCode).toBeNull();

    await prisma.documentVersion.update({ where: { id: versionId }, data: { attempts: 2, runAfter: null } });
    await runIngestionPipeline(versionId);
    const failed = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(failed.status).toBe("FAILED");
    expect(failed.errorCode).toBe("VISION_UNAVAILABLE");
    expect(failed.errorMessage).toBe(UNREAD_MESSAGE);
  });

  it("pipeline: last attempt with other content is READY, and the detail DTO lists the unread page", async () => {
    mockTranscribePage.mockRejectedValue(outage());
    const user = await signupUser("unread2@example.com");
    const { documentId, versionId } = await upload(user.cookies, await buildPdf(["text", "blank"]));
    await prisma.documentVersion.update({ where: { id: versionId }, data: { attempts: 2 } });

    await runIngestionPipeline(versionId);

    const detail = await request(app).get(`/api/documents/${documentId}`).set("Cookie", user.cookies);
    expect(detail.status).toBe(200);
    const version = detail.body.versions[0];
    expect(version.status).toBe("READY");
    expect(version.unreadPages).toEqual([2]);
    expect(version.skippedVisionPages).toEqual([]);
    expect(version.visionPageLimit).toBe(env.MAX_VISION_PAGES);
  });

  it("pipeline: the detail DTO lists the pages skipped over the vision limit", async () => {
    const user = await signupUser("unread3@example.com");
    const { documentId, versionId } = await upload(user.cookies, await buildPdf(Array(12).fill("blank")));

    await runIngestionPipeline(versionId);

    const detail = await request(app).get(`/api/documents/${documentId}`).set("Cookie", user.cookies);
    const version = detail.body.versions[0];
    expect(version.status).toBe("READY");
    expect(version.skippedVisionPages).toEqual([11, 12]);
    expect(version.unreadPages).toEqual([]);
    expect(version.visionPageLimit).toBe(origCap);
  });
});
