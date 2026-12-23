import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockEmbedDocuments,
  mockEmbedDocumentsWith,
  mockEmbedQuery,
  mockStreamAnswer,
  mockTranscribePage,
} = vi.hoisted(
  () => ({
    mockTranscribePage: vi.fn(),
    mockEmbedDocuments: vi.fn(),
    mockEmbedDocumentsWith: vi.fn(),
    mockEmbedQuery: vi.fn(),
    mockStreamAnswer: vi.fn(async ({ onToken }: { onToken: (text: string) => void }) => {
      onToken("Employees receive 15 days of annual leave [1].");
      return "Employees receive 15 days of annual leave [1].";
    }),
  }),
);

vi.mock("../src/lib/embeddings.js", () => ({
  embedDocuments: mockEmbedDocuments,
  embedDocumentsWith: mockEmbedDocumentsWith,
  embedQuery: mockEmbedQuery,
  l2Normalize: (vec: number[]) => vec,
}));

vi.mock("../src/lib/llm.js", () => ({
  generateOverview: vi.fn(async () => null),
  transcribePage: mockTranscribePage,
  rewriteQuery: vi.fn(async (_history: unknown, q: string) => q),
  streamAnswer: mockStreamAnswer,
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn((err: unknown) => (err as { status?: number }).status === 429),
}));

import { app } from "../src/app.js";
import { retrieveChunks } from "../src/chat/retrieval.js";
import { env } from "../src/env.js";
import { enqueueEmbedBackfills } from "../src/ingestion/cleanup.js";
import { parsePdf } from "../src/ingestion/parsePdf.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { executeJob } from "../src/jobs/jobQueue.js";
import { prisma } from "../src/lib/prisma.js";
import { isDown } from "../src/lib/providerHealth.js";
import { fakeEmbedAlt, fakeEmbedText } from "./fakes.js";
import { resetDb, signupUser } from "./helpers.js";
import { TEST_FILES_DIR } from "./testFilesDir.js";

const LEAVE_TEXT = "# Leave\n\nEmployees receive 15 days of annual leave each year.";

function bothVectors(texts: string[]) {
  return { primary: texts.map(fakeEmbedText), alt: texts.map(fakeEmbedAlt) };
}

async function uploadAndIngest(email: string, text = LEAVE_TEXT) {
  const user = await signupUser(email);
  const up = await request(app)
    .post("/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .attach("file", Buffer.from(text, "utf8"), "handbook.md");
  expect(up.status).toBe(201);
  const versionId = up.body.latestVersion.id as string;
  await runIngestionPipeline(versionId);
  return { user, versionId, documentId: up.body.id as string };
}

async function nullCounts(versionId: string) {
  const rows = await prisma.$queryRaw<Array<{ total: bigint; noPrimary: bigint; noAlt: bigint }>>`
    SELECT count(*) AS total,
      count(*) FILTER (WHERE "embedding" IS NULL) AS "noPrimary",
      count(*) FILTER (WHERE "embeddingAlt" IS NULL) AS "noAlt"
    FROM "Chunk" WHERE "versionId" = ${versionId}::uuid
  `;
  const row = rows[0]!;
  return { total: Number(row.total), noPrimary: Number(row.noPrimary), noAlt: Number(row.noAlt) };
}

describe("TECH-03 A3 — dual embedding columns, retrieval and backfill", () => {
  const mutableEnv = env as unknown as {
    MIN_RELEVANCE: number;
    MIN_RELEVANCE_ALT: number;
    SMALL_SCOPE_MAX_TOKENS: number;
  };
  const orig = {
    MIN_RELEVANCE: env.MIN_RELEVANCE,
    MIN_RELEVANCE_ALT: env.MIN_RELEVANCE_ALT,
    SMALL_SCOPE_MAX_TOKENS: env.SMALL_SCOPE_MAX_TOKENS,
  };

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    Object.assign(mutableEnv, orig);
    mockEmbedDocuments.mockImplementation(async (texts: string[]) => bothVectors(texts));
    mockEmbedDocumentsWith.mockImplementation(async (provider: string, texts: string[]) =>
      texts.map(provider === "gemini" ? fakeEmbedText : fakeEmbedAlt),
    );
    mockEmbedQuery.mockImplementation(async (text: string) => ({
      column: "embedding" as const,
      vector: fakeEmbedText(text),
    }));
  });

  afterAll(async () => {
    Object.assign(mutableEnv, orig);
    await resetDb();
    await prisma.$disconnect();
  });

  it("ingestion: Gemini embed fails -> alt-only chunks, version READY, one EMBED_BACKFILL job", async () => {
    mockEmbedDocuments.mockImplementationOnce(async (texts: string[]) => ({
      primary: null,
      alt: texts.map(fakeEmbedAlt),
    }));
    const { user, versionId } = await uploadAndIngest("alt-only@example.com");

    const version = await prisma.documentVersion.findUnique({ where: { id: versionId } });
    expect(version?.status).toBe("READY");
    const counts = await nullCounts(versionId);
    expect(counts.total).toBeGreaterThan(0);
    expect(counts.noPrimary).toBe(counts.total);
    expect(counts.noAlt).toBe(0);

    const jobs = await prisma.job.findMany({ where: { type: "EMBED_BACKFILL" } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ targetId: versionId, userId: user.id, status: "QUEUED" });
  });

  it("ingestion: both providers OK -> both columns filled and no backfill job", async () => {
    const { versionId } = await uploadAndIngest("both@example.com");
    const counts = await nullCounts(versionId);
    expect(counts.noPrimary).toBe(0);
    expect(counts.noAlt).toBe(0);
    expect(await prisma.job.count({ where: { type: "EMBED_BACKFILL" } })).toBe(0);
  });

  it("ingestion: both fail -> existing Phase 2 retry path (re-queued, no chunks, no backfill job)", async () => {
    mockEmbedDocuments.mockRejectedValueOnce(new Error("Both providers down"));
    const { versionId } = await uploadAndIngest("both-fail@example.com");

    const version = await prisma.documentVersion.findUnique({ where: { id: versionId } });
    expect(version?.status).toBe("QUEUED");
    expect(version?.runAfter).not.toBeNull();
    expect(version?.attempts).toBe(1);
    expect((await nullCounts(versionId)).total).toBe(0);
    expect(await prisma.job.count({ where: { type: "EMBED_BACKFILL" } })).toBe(0);
  });

  it("retrieval: primary down -> searches embeddingAlt with MIN_RELEVANCE_ALT", async () => {
    mockEmbedDocuments.mockImplementationOnce(async (texts: string[]) => ({
      primary: null,
      alt: texts.map(fakeEmbedAlt),
    }));
    const { user } = await uploadAndIngest("alt-search@example.com");

    const question = "How many days of annual leave do employees receive?";
    mockEmbedQuery.mockResolvedValueOnce({ column: "embeddingAlt", vector: fakeEmbedAlt(question) });
    const viaAlt = await retrieveChunks(user.id, question, []);
    expect(viaAlt.retrievalMode).toBe("vector-alt");
    expect(viaAlt.minRelevance).toBe(env.MIN_RELEVANCE_ALT);
    expect(viaAlt.bestSimilarity).toBeGreaterThan(0.3);
    expect(viaAlt.chunks.length).toBeGreaterThan(0);

    // The Gemini column is NULL for these chunks, so a Gemini query finds nothing by vector.
    const viaPrimary = await retrieveChunks(user.id, "zzz unrelated words", []);
    expect(viaPrimary.retrievalMode).toBe("vector");
    expect(viaPrimary.minRelevance).toBe(env.MIN_RELEVANCE);
    expect(viaPrimary.bestSimilarity).toBe(0);
  });

  it("retrieval: both providers down -> keyword-only still answers literal matches", async () => {
    const { user } = await uploadAndIngest("keyword-only@example.com");
    mockEmbedQuery.mockResolvedValue(null);

    const hit = await retrieveChunks(user.id, "annual leave", []);
    expect(hit.retrievalMode).toBe("keyword-only");
    expect(hit.bestSimilarity).toBe(0);
    expect(hit.keywordCount).toBeGreaterThan(0);
    expect(hit.chunks.length).toBeGreaterThan(0);

    const miss = await retrieveChunks(user.id, "helicopter", []);
    expect(miss.retrievalMode).toBe("keyword-only");
    expect(miss.keywordCount).toBe(0);
    expect(miss.chunks).toHaveLength(0);
  });

  it("chat: the not-found gate uses the threshold of the column that answered", async () => {
    mutableEnv.MIN_RELEVANCE = 0;
    mutableEnv.MIN_RELEVANCE_ALT = 0.99;
    // A library this small is read whole (TECH-06 F4) and skips the gate; this test is about the gate.
    mutableEnv.SMALL_SCOPE_MAX_TOKENS = 1;
    const { user } = await uploadAndIngest("threshold@example.com");
    const convRes = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});
    const convId = convRes.body.id as string;
    // Shares words with the document but not all of them, so the keyword leg stays empty.
    const question = "annual leave days employees receive monthly";

    const ask = async () =>
      request(app)
        .post(`/api/conversations/${convId}/messages`)
        .set("Origin", env.WEB_ORIGIN)
        .set("Cookie", user.cookies)
        .send({ question });

    const viaPrimary = await ask();
    expect(viaPrimary.text).toContain('"status":"COMPLETE"');

    mockEmbedQuery.mockImplementation(async (text: string) => ({
      column: "embeddingAlt" as const,
      vector: fakeEmbedAlt(text),
    }));
    const viaAlt = await ask();
    expect(viaAlt.text).toContain('"status":"NOT_FOUND"');
  });

  it("backfill job fills the missing column(s) and completes", async () => {
    mockEmbedDocuments.mockImplementationOnce(async (texts: string[]) => ({
      primary: null,
      alt: texts.map(fakeEmbedAlt),
    }));
    const { versionId } = await uploadAndIngest("backfill@example.com");
    const job = await prisma.job.findFirstOrThrow({ where: { type: "EMBED_BACKFILL" } });

    await executeJob(job.id);

    expect(mockEmbedDocumentsWith).toHaveBeenCalledTimes(1);
    expect(mockEmbedDocumentsWith.mock.calls[0]?.[0]).toBe("gemini");
    const counts = await nullCounts(versionId);
    expect(counts.noPrimary).toBe(0);
    expect(counts.noAlt).toBe(0);
    expect((await prisma.job.findUnique({ where: { id: job.id } }))?.status).toBe("COMPLETED");
  });

  it("backfill job: provider still down -> follows the normal retry policy (re-queued)", async () => {
    mockEmbedDocuments.mockImplementationOnce(async (texts: string[]) => ({
      primary: texts.map(fakeEmbedText),
      alt: null,
    }));
    const { versionId } = await uploadAndIngest("backfill-down@example.com");
    const job = await prisma.job.findFirstOrThrow({ where: { type: "EMBED_BACKFILL" } });
    mockEmbedDocumentsWith.mockRejectedValueOnce(
      Object.assign(new Error("NIM overloaded"), { status: 503 }),
    );

    await executeJob(job.id);

    const after = await prisma.job.findUnique({ where: { id: job.id } });
    expect(after?.status).toBe("QUEUED");
    expect(after?.runAfter).not.toBeNull();
    expect((await nullCounts(versionId)).noAlt).toBeGreaterThan(0);
  });

  it("startup sweep enqueues one job per READY version with a NULL column, and is idempotent", async () => {
    mockEmbedDocuments.mockImplementationOnce(async (texts: string[]) => ({
      primary: texts.map(fakeEmbedText),
      alt: null,
    }));
    const missing = await uploadAndIngest("sweep-missing@example.com");
    const complete = await uploadAndIngest("sweep-complete@example.com");
    await prisma.job.deleteMany();

    await enqueueEmbedBackfills();
    await enqueueEmbedBackfills();

    const jobs = await prisma.job.findMany({ where: { type: "EMBED_BACKFILL" } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.targetId).toBe(missing.versionId);
    expect(jobs.some((j) => j.targetId === complete.versionId)).toBe(false);
  });
});

describe("TECH-03 A4 — PDF vision degrades to the text layer", () => {
  async function scannedLikePdf(name: string): Promise<string> {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    pdfDoc.addPage([595, 842]).drawText("p1", { x: 50, y: 750, size: 12, font });
    // A second page with a real text layer: the document still has readable content (TECH-06 F6).
    pdfDoc
      .addPage([595, 842])
      .drawText("This page has a normal text layer of plain prose.", { x: 50, y: 750, size: 12, font });
    await mkdir(TEST_FILES_DIR, { recursive: true });
    const path = join(TEST_FILES_DIR, name);
    await writeFile(path, Buffer.from(await pdfDoc.save()));
    return path;
  }

  beforeEach(() => {
    mockTranscribePage.mockReset();
  });

  it("daily quota marks Gemini down and the page keeps its text layer instead of failing the document", async () => {
    mockTranscribePage.mockRejectedValue(Object.assign(new Error("per day limit"), { status: 429 }));
    const path = await scannedLikePdf("quota-vision.pdf");

    const parsed = await parsePdf(await readFile(path), { finalAttempt: true });
    expect(parsed.pages).toHaveLength(2);
    expect(parsed.pages[0]?.markdown).toBe("p1");
    expect(parsed.parseStats.fallbackPages).toEqual([1]);
    expect(parsed.parseStats.visionPages).toEqual([]);
    expect(isDown("gemini")).toBe(true);
  });

  it("still calls transcribePage while Gemini is marked down (it reads the page with NIM)", async () => {
    mockTranscribePage.mockResolvedValue({ text: "Vision text", provider: "openai" });
    const path = await scannedLikePdf("breaker-vision.pdf");
    const { markDown } = await import("../src/lib/providerHealth.js");
    markDown("gemini", 60_000);

    // Phase B: the breaker no longer skips vision; transcribePage itself goes straight to NIM.
    const parsed = await parsePdf(await readFile(path));
    expect(mockTranscribePage).toHaveBeenCalledTimes(1);
    expect(parsed.parseStats.visionPages).toEqual([1]);
    expect(parsed.parseStats.visionProviders).toEqual({ gemini: 0, openai: 1 });
    expect(parsed.pages[0]?.markdown).toBe("Vision text");
  });

  it("both vision providers fail -> the document still goes READY on the page's text layer", async () => {
    mockTranscribePage.mockRejectedValue(Object.assign(new Error("denied"), { status: 403 }));
    mockEmbedDocuments.mockImplementation(async (texts: string[]) => bothVectors(texts));
    await resetDb();
    const user = await signupUser("vision-ready@example.com");
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([595, 842]).drawText("p1 short page", { x: 50, y: 750, size: 12, font });
    pdf
      .addPage([595, 842])
      .drawText("This page has a normal text layer of plain prose.", { x: 50, y: 750, size: 12, font });
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from(await pdf.save()), "scan.pdf");
    expect(up.status).toBe(201);
    const versionId = up.body.latestVersion.id as string;
    // TECH-06 F6: before the last attempt an unreadable scanned page asks for a retry instead.
    await prisma.documentVersion.update({ where: { id: versionId }, data: { attempts: 2 } });

    await runIngestionPipeline(versionId);

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version.status).toBe("READY");
    expect(mockTranscribePage).toHaveBeenCalled();
    expect((version.parseStats as { fallbackPages: number[] }).fallbackPages).toEqual([1]);
  });
});
