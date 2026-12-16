import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockStreamAnswer } = vi.hoisted(() => ({
  mockStreamAnswer: vi.fn(async ({ onToken }: { onToken: (t: string) => void }) => {
    const answer = "Secret phrase ZebraQuantumCode42 [1].";
    onToken(answer);
    return answer;
  }),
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
  generateOverview: vi.fn(async () => null),
  transcribePage: vi.fn(async () => ({ text: "text", provider: "gemini" as const })),
  rewriteQuery: vi.fn(async (_h: unknown, q: string) => q),
  streamAnswer: mockStreamAnswer,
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

describe("Cross-user Isolation", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("returns 404 on user A documents, versions, files, and conversations when accessed by user B", async () => {
    const alice = await signupUser("alice-iso@example.com");
    const bob = await signupUser("bob-iso@example.com");

    const upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .attach("file", Buffer.from("Alice private ZebraQuantumCode42 secret.", "utf8"), "secret.txt");
    const docId = upload.body.id as string;
    const versionId = upload.body.latestVersion.id as string;
    await runIngestionPipeline(versionId);

    const aliceConv = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .send({});
    const convId = aliceConv.body.id as string;

    // Bob's lists are empty
    const bobDocs = await request(app).get("/api/documents").set("Cookie", bob.cookies);
    expect(bobDocs.status).toBe(200);
    expect(bobDocs.body.documents).toEqual([]);

    const bobConvs = await request(app).get("/api/conversations").set("Cookie", bob.cookies);
    expect(bobConvs.status).toBe(200);
    expect(bobConvs.body.conversations).toEqual([]);

    // Document & version endpoints -> 404
    expect((await request(app).get(`/api/documents/${docId}`).set("Cookie", bob.cookies)).status).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/api/documents/${docId}`)
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
          .send({ title: "hijack" })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(`/api/documents/${docId}`)
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/api/documents/${docId}/versions`)
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
          .attach("file", Buffer.from("v2", "utf8"), "v2.txt")
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(`/api/documents/${docId}/versions/${versionId}`)
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/documents/${docId}/versions/${versionId}/file`)
          .set("Cookie", bob.cookies)
      ).status,
    ).toBe(404);

    // Conversation endpoints -> 404
    expect(
      (
        await request(app)
          .post("/api/conversations")
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
          .send({ scopeDocumentIds: [docId] })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/api/conversations/${convId}`)
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
          .send({ title: "hijack" })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(`/api/conversations/${convId}`)
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/conversations/${convId}/messages`)
          .set("Cookie", bob.cookies)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/api/conversations/${convId}/messages`)
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
          .send({ question: "ZebraQuantumCode42" })
      ).status,
    ).toBe(404);
  });

  it("never returns user A chunks to user B even when B has own docs and asks A's exact text", async () => {
    const alice = await signupUser("alice-rag@example.com");
    const bob = await signupUser("bob-rag@example.com");

    const aliceUp = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .attach(
        "file",
        Buffer.from("Alice secret code is ZebraQuantumCode42.", "utf8"),
        "alice.txt",
      );
    await runIngestionPipeline(aliceUp.body.latestVersion.id as string);

    const bobUp = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", bob.cookies)
      .attach("file", Buffer.from("Bob public baking recipe uses flour and milk.", "utf8"), "bob.txt");
    await runIngestionPipeline(bobUp.body.latestVersion.id as string);

    const bobRetrieval = await retrieveChunks(bob.id, "ZebraQuantumCode42", []);
    for (const chunk of bobRetrieval.chunks) {
      expect(chunk.content).not.toContain("ZebraQuantumCode42");
      expect(chunk.documentTitle).toBe("bob");
    }
    expect(bobRetrieval.keywordCount).toBe(0);
  });
});
