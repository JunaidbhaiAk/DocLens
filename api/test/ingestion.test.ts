import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateOverview, mockTranscribePage } = vi.hoisted(() => ({
  mockGenerateOverview: vi.fn(async () => ({
    summary: "Leave policy overview covering annual leave days and carryover rules.",
    keyTopics: ["Annual Leave", "Carryover"],
    suggestedQuestions: [
      "How many annual leave days do employees receive?",
      "Can unused leave roll over?",
      "What is the carryover limit?",
      "Who is eligible for annual leave?",
      "When does carryover expire?",
    ],
  })),
  mockTranscribePage: vi.fn(async () => ({
    text: "## Transcribed Page\n| Item | Value |\n| --- | --- |\n| Days | 10 |",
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
  summarizeVersionChanges: vi.fn(async (diffs: Array<{ id: string; fallbackTitle: string }>) =>
    diffs.map((d) => ({ id: d.id, title: d.fallbackTitle })),
  ),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { sweepOrphanFiles } from "../src/ingestion/cleanup.js";
import { parseDocx } from "../src/ingestion/parseDocx.js";
import { prisma } from "../src/lib/prisma.js";
import { saveUploadedFile } from "../src/lib/storage.js";
import {
  isStored,
  resetDb,
  signupUser,
  processVersion,
  runExtras,
  runJobNow,
  versionJob,
} from "./helpers.js";

describe("Ingestion Pipeline & Recovery", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("ingests markdown, stores chunks with embeddings and overview, swaps versions, and preserves live version on failure", async () => {
    const user = await signupUser("ingest@example.com");

    const v1Upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach(
        "file",
        Buffer.from("# Leave Policy\n\nEmployees get 10 days of annual leave.", "utf8"),
        "leave.md",
      );
    expect(v1Upload.status).toBe(201);
    const docId = v1Upload.body.id as string;
    const v1Id = v1Upload.body.latestVersion.id as string;

    await processVersion(v1Id);
    await runExtras(v1Id);

    const docAfterV1 = await prisma.document.findUnique({ where: { id: docId } });
    const v1Row = await prisma.documentVersion.findUnique({ where: { id: v1Id } });
    const v1Chunks = await prisma.chunk.count({ where: { versionId: v1Id } });

    expect(docAfterV1?.currentVersionId).toBe(v1Id);
    expect(v1Row?.status).toBe("READY");
    expect(v1Row?.overview).not.toBeNull();
    expect(v1Chunks).toBeGreaterThan(0);

    // Upload v2 and swap atomically
    const v2Upload = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach(
        "file",
        Buffer.from("# Leave Policy\n\nEmployees get 15 days of annual leave.", "utf8"),
        "leave-v2.md",
      );
    expect(v2Upload.status).toBe(201);
    const v2Id = v2Upload.body.latestVersion.id as string;

    await processVersion(v2Id);

    const docAfterV2 = await prisma.document.findUnique({ where: { id: docId } });
    const v1AfterSwap = await prisma.documentVersion.findUnique({ where: { id: v1Id } });
    const v2AfterSwap = await prisma.documentVersion.findUnique({ where: { id: v2Id } });
    const v1ChunksAfterSwap = await prisma.chunk.count({ where: { versionId: v1Id } });
    const v2ChunksAfterSwap = await prisma.chunk.count({ where: { versionId: v2Id } });

    expect(docAfterV2?.currentVersionId).toBe(v2Id);
    expect(v1AfterSwap?.status).toBe("SUPERSEDED");
    expect(v2AfterSwap?.status).toBe("READY");
    expect(v1ChunksAfterSwap).toBe(0);
    expect(v2ChunksAfterSwap).toBeGreaterThan(0);

    // Upload v3 that fails (whitespace-only -> NO_TEXT): v2 must stay current
    const v3Upload = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("   \n   ", "utf8"), "empty-text.txt");
    expect(v3Upload.status).toBe(201);
    const v3Id = v3Upload.body.latestVersion.id as string;

    await processVersion(v3Id);

    const docAfterV3 = await prisma.document.findUnique({ where: { id: docId } });
    const v3Row = await prisma.documentVersion.findUnique({ where: { id: v3Id } });
    expect(docAfterV3?.currentVersionId).toBe(v2Id);
    expect(v3Row?.status).toBe("FAILED");
    expect(v3Row?.errorCode).toBe("NO_TEXT");
  });

  it("still marks version READY when overview generation returns null", async () => {
    mockGenerateOverview.mockResolvedValueOnce(null as never);
    const user = await signupUser("nooverview@example.com");

    const upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Plain document content for testing.", "utf8"), "plain.txt");

    const docId = upload.body.id as string;
    const versionId = upload.body.latestVersion.id as string;

    await processVersion(versionId);
    await runExtras(versionId);

    const doc = await prisma.document.findUnique({ where: { id: docId } });
    const version = await prisma.documentVersion.findUnique({ where: { id: versionId } });
    expect(doc?.currentVersionId).toBe(versionId);
    expect(version?.status).toBe("READY");
    expect(version?.overview).toBeNull();
  });

  it("takes over the versions of dead workers and sweeps orphan files", async () => {
    const user = await signupUser("recover@example.com");

    const upload1 = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Doc one", "utf8"), "one.txt");
    const v1Id = upload1.body.latestVersion.id as string;

    const upload2 = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Doc two", "utf8"), "two.txt");
    const v2Id = upload2.body.latestVersion.id as string;

    // Both workers died mid-run: the lease ran out with the job still RUNNING.
    const died = async (versionId: string, attempts: number, stage: string) => {
      await prisma.documentVersion.update({
        where: { id: versionId },
        data: { status: "PROCESSING", stage },
      });
      await prisma.job.update({
        where: { id: (await versionJob(versionId)).id },
        data: { status: "RUNNING", attempts, leaseUntil: new Date(Date.now() - 1000) },
      });
    };
    await died(v1Id, 1, "embedding");
    await died(v2Id, 3, "parsing");

    const orphanId = randomUUID();
    const orphanSource = join(tmpdir(), `doclens-test-${orphanId}`);
    await writeFile(orphanSource, "orphan bytes");
    await saveUploadedFile(orphanSource, user.id, orphanId);
    await unlink(orphanSource);

    await runJobNow((await versionJob(v1Id)).id);
    await runJobNow((await versionJob(v2Id)).id);
    // Two hours on, so both objects are past the age the sweep leaves alone.
    await sweepOrphanFiles(Date.now() + 2 * 60 * 60 * 1000);

    const v1After = await prisma.documentVersion.findUnique({ where: { id: v1Id } });
    const v2After = await prisma.documentVersion.findUnique({ where: { id: v2Id } });
    expect(v1After?.status).toBe("READY");
    expect(v1After?.stage).toBeNull();
    expect(v2After?.status).toBe("FAILED");
    expect(v2After?.errorCode).toBe("INTERRUPTED");
    expect(await isStored(user.id, orphanId)).toBe(false);
    expect(await isStored(user.id, v1Id)).toBe(true);
  });

  it("converts DOCX tables without thead/th into GFM pipe tables", async () => {
    const docxPath = resolve(process.cwd(), "..", "eval", "docs", "vendor-sla.docx");
    const parsed = await parseDocx(await readFile(docxPath));
    const md = parsed.pages[0]?.markdown ?? "";

    expect(md).toContain("| Monthly Uptime | Service Credit |");
    expect(md).toContain("| --- | --- |");
    expect(md).toContain("| Below 99.0% | 25% credit |");
  });
});
