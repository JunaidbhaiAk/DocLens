import { Prisma } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockEmbedDocuments,
  mockExtractWatchOuts,
  mockGenerateOverview,
  mockSummarizeVersionChanges,
} = vi.hoisted(() => ({
  mockEmbedDocuments: vi.fn(async (texts: string[]) => ({
    primary: texts.map(() => [1, ...new Array<number>(1535).fill(0)]),
    alt: texts.map(() => [1, ...new Array<number>(2047).fill(0)]),
  })),
  mockExtractWatchOuts: vi.fn(async () => [
    {
      category: "DEADLINES",
      title: "Claims must be filed within 30 days",
      quote: "Claims must be filed within 30 days.",
      keyFigures: ["30 days"],
      question: "When must claims be filed?",
    },
  ]),
  mockGenerateOverview: vi.fn(async () => ({
    summary: "Short summary.",
    keyTopics: ["Claims"],
    suggestedQuestions: ["Q1?", "Q2?", "Q3?", "Q4?", "Q5?"],
  })),
  mockSummarizeVersionChanges: vi.fn(async () => []),
}));

vi.mock("../src/lib/embeddings.js", () => ({
  embedDocuments: mockEmbedDocuments,
  embedQuery: vi.fn(async () => ({
    column: "embedding" as const,
    vector: [1, ...new Array<number>(1535).fill(0)],
  })),
}));

vi.mock("../src/lib/llm.js", () => ({
  generateOverview: mockGenerateOverview,
  transcribePage: vi.fn(async () => ({ text: "Transcribed", provider: "gemini" as const })),
  rewriteQuery: vi.fn(async (_h: unknown, q: string) => q),
  streamAnswer: vi.fn(async () => "Answer [1]."),
  summarizeVersionChanges: mockSummarizeVersionChanges,
  extractWatchOuts: mockExtractWatchOuts,
  extractKeyDates: vi.fn(async () => []),
  isDailyQuotaError: vi.fn((err: unknown) => {
    if (typeof err === "object" && err !== null) {
      const msg = (err as { message?: unknown }).message;
      const status = (err as { status?: unknown }).status;
      return status === 429 && typeof msg === "string" && /per[\s-]*day|1800s/i.test(msg);
    }
    return false;
  }),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { recoverInterruptedVersions } from "../src/ingestion/cleanup.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import {
  claimNextJobId,
  claimNextVersionId,
  startIngestionWorker,
  stopIngestionWorker,
} from "../src/ingestion/worker.js";
import { executeJob } from "../src/jobs/jobQueue.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

// Ingestion also queues a key dates scan, which would be claimed ahead of the job under test.
const dropKeyDateJobs = () => prisma.job.deleteMany({ where: { type: "KEY_DATES" } });

describe("Phase 2 Reliability — Auto-Retry Backoff (2.1) & Background Jobs (2.2)", () => {
  beforeEach(async () => {
    await stopIngestionWorker();
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await stopIngestionWorker();
    await resetDb();
    await prisma.$disconnect();
  });

  it("2.1: transient failures re-queue with backoff + provider retryDelay; permanent & 3rd attempt & daily quota fail cleanly", async () => {
    const user = await signupUser("retry-phase2@example.com");

    // 1. Transient failure re-queues with runAfter = now + 30s * 2^1 = +60s
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Annual leave is 15 days per year.", "utf8"), "retry.md");
    expect(up.status).toBe(201);
    const v1Id = up.body.latestVersion.id as string;

    mockEmbedDocuments.mockRejectedValueOnce(new Error("Embedding outage"));
    const tBefore1 = Date.now();
    await runIngestionPipeline(v1Id);

    const afterTry1 = await prisma.documentVersion.findUnique({ where: { id: v1Id } });
    expect(afterTry1?.status).toBe("QUEUED");
    expect(afterTry1?.stage).toBeNull();
    expect(afterTry1?.attempts).toBe(1);
    expect(afterTry1?.runAfter).not.toBeNull();
    const delay1Ms = afterTry1!.runAfter!.getTime() - tBefore1;
    expect(delay1Ms).toBeGreaterThanOrEqual(55_000);

    // 2. Worker claim respects runAfter gate
    expect(await claimNextVersionId()).toBeNull();

    await prisma.documentVersion.update({
      where: { id: v1Id },
      data: { runAfter: new Date(Date.now() - 1000) },
    });
    expect(await claimNextVersionId()).toBe(v1Id);

    // 3. Provider retryDelay > exponential (180s > 120s for attempt 2) takes larger delay
    mockEmbedDocuments.mockRejectedValueOnce(
      Object.assign(new Error('{"details":[{"retryDelay":"180s"}]}'), { status: 503 }),
    );
    const tBefore2 = Date.now();
    await runIngestionPipeline(v1Id);
    const afterTry2 = await prisma.documentVersion.findUnique({ where: { id: v1Id } });
    expect(afterTry2?.status).toBe("QUEUED");
    expect(afterTry2?.attempts).toBe(2);
    expect(afterTry2!.runAfter!.getTime() - tBefore2).toBeGreaterThanOrEqual(170_000);

    // 4. Attempt 3 reaches MAX_BACKGROUND_ATTEMPTS -> FAILED
    await prisma.documentVersion.update({
      where: { id: v1Id },
      data: { runAfter: new Date(Date.now() - 1000) },
    });
    mockEmbedDocuments.mockRejectedValueOnce(new Error("Still down"));
    await runIngestionPipeline(v1Id);
    const afterTry3 = await prisma.documentVersion.findUnique({ where: { id: v1Id } });
    expect(afterTry3?.status).toBe("FAILED");
    expect(afterTry3?.attempts).toBe(3);
    expect(afterTry3?.runAfter).toBeNull();
    expect(afterTry3?.errorCode).toBe("EMBEDDING_FAILED");

    // 5. Permanent error (NO_TEXT) goes immediately to FAILED
    const permUp = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("   \n  ", "utf8"), "empty.txt");
    expect(permUp.status).toBe(201);
    await runIngestionPipeline(permUp.body.latestVersion.id as string);
    const permRow = await prisma.documentVersion.findUnique({
      where: { id: permUp.body.latestVersion.id as string },
    });
    expect(permRow?.status).toBe("FAILED");
    expect(permRow?.errorCode).toBe("NO_TEXT");
    expect(permRow?.attempts).toBe(1);

    // 6. Daily-quota 429 (>15m retryDelay) goes straight to FAILED without retry
    const quotaUp = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Policy content line.", "utf8"), "quota2.md");
    expect(quotaUp.status).toBe(201);
    const quotaVId = quotaUp.body.latestVersion.id as string;
    mockEmbedDocuments.mockRejectedValueOnce(
      Object.assign(new Error('{"error":{"code":429,"details":[{"retryDelay":"1800s"}]}}'), {
        status: 429,
      }),
    );
    await runIngestionPipeline(quotaVId);
    const quotaRow = await prisma.documentVersion.findUnique({ where: { id: quotaVId } });
    expect(quotaRow?.status).toBe("FAILED");
    expect(quotaRow?.errorCode).toBe("AI_QUOTA_EXCEEDED");
    expect(quotaRow?.attempts).toBe(1);
    expect(quotaRow?.runAfter).toBeNull();

    // 7. Per-minute 429 asking for a 60s–15m wait re-queues at the provider delay (not FAILED)
    const rateUp = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Rate limited content line.", "utf8"), "rate.md");
    expect(rateUp.status).toBe(201);
    const rateVId = rateUp.body.latestVersion.id as string;
    mockEmbedDocuments.mockRejectedValueOnce(
      Object.assign(new Error('{"error":{"code":429,"details":[{"retryDelay":"300s"}]}}'), {
        status: 429,
      }),
    );
    const tBeforeRate = Date.now();
    await runIngestionPipeline(rateVId);
    const rateRow = await prisma.documentVersion.findUnique({ where: { id: rateVId } });
    expect(rateRow?.status).toBe("QUEUED");
    expect(rateRow?.errorCode).toBeNull();
    expect(rateRow!.runAfter!.getTime() - tBeforeRate).toBeGreaterThanOrEqual(295_000);
  });

  it("2.2: watch-outs & changes/retry return 202 idempotently, run via worker, enforce 404 isolation & recover on restart", async () => {
    const userA = await signupUser("jobs-a@example.com");
    const userB = await signupUser("jobs-b@example.com");

    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userA.cookies)
      .attach("file", Buffer.from("Claims must be filed within 30 days.", "utf8"), "policy.md");
    expect(up.status).toBe(201);
    const docId = up.body.id as string;
    const v1Id = up.body.latestVersion.id as string;
    await runIngestionPipeline(v1Id);

    // Simulate legacy pre-F4 doc with null watchOuts
    await prisma.documentVersion.update({
      where: { id: v1Id },
      data: { watchOuts: Prisma.DbNull },
    });

    // Cross-user isolation returns 404
    const bWatch = await request(app)
      .post(`/api/documents/${docId}/watch-outs`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userB.cookies);
    expect(bWatch.status).toBe(404);

    // Endpoint returns 202 + QUEUED job, and duplicate request returns the exact same job
    const jobRes1 = await request(app)
      .post(`/api/documents/${docId}/watch-outs`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userA.cookies);
    expect(jobRes1.status).toBe(202);
    expect(jobRes1.body.type).toBe("WATCH_OUTS");
    expect(jobRes1.body.status).toBe("QUEUED");

    const jobRes2 = await request(app)
      .post(`/api/documents/${docId}/watch-outs`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userA.cookies);
    expect(jobRes2.status).toBe(202);
    expect(jobRes2.body.id).toBe(jobRes1.body.id);

    const jobCount = await prisma.job.count({ where: { targetId: v1Id, type: "WATCH_OUTS" } });
    expect(jobCount).toBe(1);

    // Document detail DTO surfaces active watchOutsJob
    const detailQueued = await request(app).get(`/api/documents/${docId}`).set("Cookie", userA.cookies);
    expect(detailQueued.body.watchOutsJob?.id).toBe(jobRes1.body.id);
    expect(detailQueued.body.watchOutsJob?.status).toBe("QUEUED");

    // Test startup recovery for interrupted RUNNING job
    await prisma.job.update({ where: { id: jobRes1.body.id as string }, data: { status: "RUNNING" } });
    await recoverInterruptedVersions();
    const recoveredJob = await prisma.job.findUnique({ where: { id: jobRes1.body.id as string } });
    expect(recoveredJob?.status).toBe("QUEUED");

    // Start worker -> claims job, runs it, updates watchOuts cleanly
    startIngestionWorker();
    const deadline = Date.now() + 5000;
    let completed = false;
    while (Date.now() < deadline) {
      const detail = await request(app).get(`/api/documents/${docId}`).set("Cookie", userA.cookies);
      if (detail.body.watchOutsJob?.status === "COMPLETED") {
        expect(detail.body.versions[0].watchOuts.status).toBe("READY");
        expect(detail.body.versions[0].watchOuts.items).toHaveLength(1);
        completed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(completed).toBe(true);
    await stopIngestionWorker();

    // Verify change summary retry job idempotency, 404 isolation, and execution
    const v2Up = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userA.cookies)
      .attach("file", Buffer.from("Claims must be filed within 60 days.", "utf8"), "policy-v2.md");
    expect(v2Up.status).toBe(201);
    const v2Id = v2Up.body.latestVersion.id as string;
    mockSummarizeVersionChanges.mockRejectedValueOnce(new Error("Temporary diff failure"));
    await runIngestionPipeline(v2Id);
    await dropKeyDateJobs();

    const bRetry = await request(app)
      .post(`/api/documents/${docId}/versions/${v2Id}/changes/retry`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userB.cookies);
    expect(bRetry.status).toBe(404);

    const cRetry1 = await request(app)
      .post(`/api/documents/${docId}/versions/${v2Id}/changes/retry`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userA.cookies);
    expect(cRetry1.status).toBe(202);
    expect(cRetry1.body.type).toBe("CHANGE_SUMMARY");

    const cRetry2 = await request(app)
      .post(`/api/documents/${docId}/versions/${v2Id}/changes/retry`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userA.cookies);
    expect(cRetry2.status).toBe(202);
    expect(cRetry2.body.id).toBe(cRetry1.body.id);

    const claimedId = await claimNextJobId();
    expect(claimedId).toBe(cRetry1.body.id);
    await executeJob(claimedId!);

    const changesDetail = await request(app)
      .get(`/api/documents/${docId}/versions/${v2Id}/changes`)
      .set("Cookie", userA.cookies);
    expect(changesDetail.status).toBe(200);
    expect(changesDetail.body.summary.status).toBe("READY");
    expect(changesDetail.body.retryJob?.status).toBe("COMPLETED");
  });

  it("2.2: a timed-out background job re-queues (plain Error('Timeout') from the NIM client), a non-transient plain error fails", async () => {
    const user = await signupUser("timeout-phase2@example.com");
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Claims must be filed within 30 days.", "utf8"), "t.md");
    const docId = up.body.id as string;
    const versionId = up.body.latestVersion.id as string;
    await runIngestionPipeline(versionId);
    await dropKeyDateJobs();

    mockExtractWatchOuts.mockRejectedValueOnce(new Error("Timeout"));
    const res = await request(app)
      .post(`/api/documents/${docId}/watch-outs`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies);
    expect(res.status).toBe(202);
    await executeJob((await claimNextJobId())!);

    const retried = await prisma.job.findUnique({ where: { id: res.body.id as string } });
    expect(retried?.status).toBe("QUEUED");
    expect(retried?.runAfter).not.toBeNull();
    expect(retried?.attempts).toBe(1);

    await prisma.job.update({ where: { id: retried!.id }, data: { runAfter: new Date(Date.now() - 1000) } });
    mockExtractWatchOuts.mockRejectedValueOnce(new Error("Schema mismatch"));
    await executeJob((await claimNextJobId())!);
    const failed = await prisma.job.findUnique({ where: { id: retried!.id } });
    expect(failed?.status).toBe("FAILED");
  });
});
