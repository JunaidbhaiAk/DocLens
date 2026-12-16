import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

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
  transcribePage: vi.fn(async () => ({ text: "text", provider: "gemini" as const })),
  rewriteQuery: vi.fn(async (_h: unknown, q: string) => q),
  streamAnswer: vi.fn(async () => "ok"),
  summarizeVersionChanges: vi.fn(async (diffs: Array<{ id: string; fallbackTitle: string }>) =>
    diffs.map((d) => ({ id: d.id, title: d.fallbackTitle })),
  ),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { retrieveChunks } from "../src/chat/retrieval.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

describe("Document Versioning", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("retrieves v1 while v2 is processing, swaps atomically to v2 deleting v1 chunks, and keeps v2 live if v3 fails", async () => {
    const user = await signupUser("ver-test@example.com");

    const v1Up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach(
        "file",
        Buffer.from("Employees receive 10 days of annual leave.", "utf8"),
        "policy.txt",
      );
    const docId = v1Up.body.id as string;
    const v1Id = v1Up.body.latestVersion.id as string;
    await runIngestionPipeline(v1Id);

    const r1 = await retrieveChunks(user.id, "annual leave days", [docId]);
    expect(r1.chunks.some((c) => c.content.includes("10 days"))).toBe(true);

    // Upload v2 (QUEUED) — retrieval must still only see v1
    const v2Up = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach(
        "file",
        Buffer.from("Employees receive 15 days of annual leave.", "utf8"),
        "policy-v2.txt",
      );
    const v2Id = v2Up.body.latestVersion.id as string;

    const rWhileQueued = await retrieveChunks(user.id, "annual leave days", [docId]);
    expect(rWhileQueued.chunks.every((c) => c.versionId === v1Id)).toBe(true);
    expect(rWhileQueued.chunks.some((c) => c.content.includes("15 days"))).toBe(false);

    // Ingest v2 -> atomic swap
    await runIngestionPipeline(v2Id);

    const v1ChunksAfterSwap = await prisma.chunk.count({ where: { versionId: v1Id } });
    const v2ChunksAfterSwap = await prisma.chunk.count({ where: { versionId: v2Id } });
    expect(v1ChunksAfterSwap).toBe(0);
    expect(v2ChunksAfterSwap).toBeGreaterThan(0);

    const rAfterSwap = await retrieveChunks(user.id, "annual leave days", [docId]);
    expect(rAfterSwap.chunks.every((c) => c.versionId === v2Id)).toBe(true);
    expect(rAfterSwap.chunks.some((c) => c.content.includes("15 days"))).toBe(true);
    expect(rAfterSwap.chunks.some((c) => c.content.includes("10 days"))).toBe(false);

    // Upload v3 that fails -> v2 stays live
    const v3Up = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("   ", "utf8"), "policy-v3.txt");
    const v3Id = v3Up.body.latestVersion.id as string;
    await runIngestionPipeline(v3Id);

    const docAfterFail = await prisma.document.findUnique({ where: { id: docId } });
    expect(docAfterFail?.currentVersionId).toBe(v2Id);

    const rAfterFail = await retrieveChunks(user.id, "annual leave days", [docId]);
    expect(rAfterFail.chunks.some((c) => c.content.includes("15 days"))).toBe(true);
  });
});
