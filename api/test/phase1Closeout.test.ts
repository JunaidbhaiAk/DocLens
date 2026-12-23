import { PDFDocument, StandardFonts } from "pdf-lib";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const { mockGenerateOverview, mockExtractWatchOuts, mockSummarizeChanges, mockTranscribePage } =
  vi.hoisted(() => ({
    mockGenerateOverview: vi.fn(
      async (): Promise<{
        summary: string;
        keyTopics: string[];
        suggestedQuestions: string[];
      } | null> => ({
        summary: "Leave policy summary.",
        keyTopics: ["Leave"],
        suggestedQuestions: ["Q1?", "Q2?", "Q3?", "Q4?", "Q5?"],
      }),
    ),
    mockExtractWatchOuts: vi.fn(async () => []),
    mockSummarizeChanges: vi.fn(
      async (diffs: Array<{ id: string; fallbackTitle: string }>) =>
        diffs.map((d) => ({ id: d.id, title: d.fallbackTitle })),
    ),
    mockTranscribePage: vi.fn(async () => ({
      text: "Transcribed page",
      provider: "gemini" as const,
    })),
  }));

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
  generateOverview: mockGenerateOverview,
  transcribePage: mockTranscribePage,
  rewriteQuery: vi.fn(async (_h: unknown, q: string) => q),
  streamAnswer: vi.fn(async ({ onToken }: { onToken: (t: string) => void }) => {
    onToken("ok [1]");
    return "ok [1]";
  }),
  summarizeVersionChanges: mockSummarizeChanges,
  extractWatchOuts: mockExtractWatchOuts,
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { parsePdf } from "../src/ingestion/parsePdf.js";
import { prisma } from "../src/lib/prisma.js";
import {
  resetDb,
  signupUser,
  processVersion,
  runExtras,
  versionJob,
} from "./helpers.js";
import { TEST_FILES_DIR } from "./testFilesDir.js";

describe("Phase 1 Close-out (C4) — Parallel Summary, Degrade, Vision Order & Worker Wake", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("change summary exists when v2 turns READY; a failing extra job degrades cleanly without blocking READY", async () => {
    const user = await signupUser("p1-c4@example.com");

    const upV1 = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Annual leave is 15 days.", "utf8"), "leave.md");
    expect(upV1.status).toBe(201);
    const docId = upV1.body.id as string;
    await processVersion(upV1.body.latestVersion.id as string);

    // Fail watch-outs & return null overview + fail change summary on v2; v2 must still become READY
    mockGenerateOverview.mockResolvedValueOnce(null);
    mockExtractWatchOuts.mockRejectedValueOnce(new Error("Watchouts AI 503"));
    mockSummarizeChanges.mockRejectedValueOnce(new Error("Changes AI 503"));

    const upV2 = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Annual leave is 20 days.", "utf8"), "leave-v2.md");
    expect(upV2.status).toBe(201);
    const v2Id = upV2.body.latestVersion.id as string;

    await processVersion(v2Id);

    const beforeExtras = await request(app)
      .get(`/api/documents/${docId}/versions/${v2Id}/changes`)
      .set("Cookie", user.cookies);
    expect(beforeExtras.body.summary).toMatchObject({ status: "PENDING", totalChanges: 0, changes: [] });
    await runExtras(v2Id);

    const detail = await request(app).get(`/api/documents/${docId}`).set("Cookie", user.cookies);
    expect(detail.status).toBe(200);
    expect(detail.body.currentVersionId).toBe(v2Id);
    expect(detail.body.versions[0].status).toBe("READY");
    expect(detail.body.versions[0].overview).toBeNull();
    expect(detail.body.versions[0].watchOuts.status).toBe("UNAVAILABLE");

    // The row written with the swap says the comparison could not be described
    const changesRes = await request(app)
      .get(`/api/documents/${docId}/versions/${v2Id}/changes`)
      .set("Cookie", user.cookies);
    expect(changesRes.status).toBe(200);
    expect(changesRes.body.summary.status).toBe("UNAVAILABLE");
  });

  it("vision output preserves page order even when earlier pages resolve slower; an upload is left for the worker", async () => {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    // Two scanned-like (< 20 chars) pages so both enter targets
    pdfDoc.addPage([595, 842]).drawText("p1", { x: 50, y: 750, size: 12, font });
    pdfDoc.addPage([595, 842]).drawText("p2", { x: 50, y: 750, size: 12, font });
    const bytes = Buffer.from(await pdfDoc.save());

    const tmpPath = join(TEST_FILES_DIR, "vision-order-test.pdf");
    await import("node:fs/promises").then((fs) => fs.mkdir(TEST_FILES_DIR, { recursive: true }));
    await writeFile(tmpPath, bytes);

    let callIdx = 0;
    mockTranscribePage.mockImplementation(async () => {
      const idx = ++callIdx;
      if (idx === 1) {
        await new Promise((r) => setTimeout(r, 40));
        return { text: "Page One Slow Output", provider: "gemini" as const };
      }
      return { text: "Page Two Fast Output", provider: "gemini" as const };
    });

    const parsed = await parsePdf(await readFile(tmpPath));
    expect(parsed.pages).toHaveLength(2);
    expect(parsed.pages[0]?.page).toBe(1);
    expect(parsed.pages[0]?.markdown).toBe("Page One Slow Output");
    expect(parsed.pages[1]?.page).toBe(2);
    expect(parsed.pages[1]?.markdown).toBe("Page Two Fast Output");
    expect(parsed.parseStats.visionPages).toEqual([1, 2]);

    // The API only writes the job; no worker runs in this process.
    const user = await signupUser("wake-noop@example.com");
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Queued only text.", "utf8"), "queued.md");
    expect(up.status).toBe(201);

    await new Promise((r) => setTimeout(r, 30));

    const vRow = await prisma.documentVersion.findUnique({
      where: { id: up.body.latestVersion.id as string },
      select: { status: true },
    });
    expect(vRow?.status).toBe("QUEUED");
    const job = await versionJob(up.body.latestVersion.id as string);
    expect(job).toMatchObject({ status: "QUEUED", attempts: 0 });
  });
});
