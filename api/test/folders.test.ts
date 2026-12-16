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
  rewriteQuery: vi.fn(async (_history: unknown, q: string) => q),
  streamAnswer: vi.fn(async ({ onToken }: { onToken: (text: string) => void }) => {
    const answer = "Folder doc mentions penguins live in Antarctica [1].";
    onToken(answer);
    return answer;
  }),
  summarizeVersionChanges: vi.fn(async (diffs: Array<{ id: string; fallbackTitle: string }>) =>
    diffs.map((d) => ({ id: d.id, title: d.fallbackTitle })),
  ),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

describe("Folders & Workspace Tree API", () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("enforces max 3 folder levels, cycle prevention, and cross-user 404 isolation", async () => {
    const alice = await signupUser("alice-folders@example.com");
    const bob = await signupUser("bob-folders@example.com");

    const f1 = await request(app)
      .post("/api/folders")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .send({ name: "Level 1" });
    expect(f1.status).toBe(201);

    const f2 = await request(app)
      .post("/api/folders")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .send({ name: "Level 2", parentId: f1.body.id });
    expect(f2.status).toBe(201);

    const f3 = await request(app)
      .post("/api/folders")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .send({ name: "Level 3", parentId: f2.body.id });
    expect(f3.status).toBe(201);

    const f4 = await request(app)
      .post("/api/folders")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .send({ name: "Level 4", parentId: f3.body.id });
    expect(f4.status).toBe(400);
    expect(f4.body.error.code).toBe("FOLDER_DEPTH_EXCEEDED");

    const cycleMove = await request(app)
      .patch(`/api/folders/${f1.body.id}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", alice.cookies)
      .send({ parentId: f2.body.id });
    expect(cycleMove.status).toBe(400);
    expect(cycleMove.body.error.code).toBe("INVALID_FOLDER_MOVE");

    const bobRead = await request(app)
      .get(`/api/folders/${f1.body.id}`)
      .set("Cookie", bob.cookies);
    expect(bobRead.status).toBe(404);

    const bobUploadIntoAliceFolder = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", bob.cookies)
      .field("folderId", f1.body.id)
      .attach("file", Buffer.from("Hello world", "utf8"), "b.md");
    expect(bobUploadIntoAliceFolder.status).toBe(404);
  });

  it("builds workspace tree, supports dynamic folder chat, and recursively deletes folder docs & redacts citations", async () => {
    const user = await signupUser("workspace@example.com");

    const rootFolder = await request(app)
      .post("/api/folders")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ name: "National Geographic" });
    expect(rootFolder.status).toBe(201);

    const subFolder = await request(app)
      .post("/api/folders")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ name: "Antarctica", parentId: rootFolder.body.id });
    expect(subFolder.status).toBe(201);

    const upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .field("folderId", subFolder.body.id)
      .attach("file", Buffer.from("# Penguins\n\nEmperor penguins live in Antarctica.", "utf8"), "penguins.md");
    expect(upload.status).toBe(201);
    expect(upload.body.folderId).toBe(subFolder.body.id);
    await runIngestionPipeline(upload.body.latestVersion.id as string);

    const treeRes = await request(app).get("/api/workspace/tree").set("Cookie", user.cookies);
    expect(treeRes.status).toBe(200);
    expect(treeRes.body.folders).toHaveLength(1);
    expect(treeRes.body.folders[0].documentCount).toBe(1);
    expect(treeRes.body.folders[0].subfolderCount).toBe(1);
    expect(treeRes.body.folders[0].children[0].documents).toHaveLength(1);

    const conv = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ folderId: rootFolder.body.id });
    expect(conv.status).toBe(201);
    expect(conv.body.folderId).toBe(rootFolder.body.id);
    expect(conv.body.folderName).toBe("National Geographic");

    const askRes = await request(app)
      .post(`/api/conversations/${conv.body.id}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: "Where do emperor penguins live?" });
    expect(askRes.status).toBe(200);
    expect(askRes.text).toContain("Folder doc mentions penguins live in Antarctica [1].");

    const delRes = await request(app)
      .delete(`/api/folders/${rootFolder.body.id}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies);
    expect(delRes.status).toBe(200);
    expect(delRes.body).toEqual({ deletedDocuments: 1, deletedFolders: 2 });

    const msgsRes = await request(app)
      .get(`/api/conversations/${conv.body.id}/messages`)
      .set("Cookie", user.cookies);
    expect(msgsRes.status).toBe(200);
    const assistantMsg = msgsRes.body.messages.find((m: { role: string }) => m.role === "ASSISTANT");
    expect(assistantMsg.status).toBe("REDACTED");
    expect(assistantMsg.citations[0].sourceDeleted).toBe(true);
  });
});
