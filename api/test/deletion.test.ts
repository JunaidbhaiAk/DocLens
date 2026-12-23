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
  streamAnswer: vi.fn(async ({ onToken }: { onToken: (t: string) => void }) => {
    const answer = "The stipend is $500 per year [1].";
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
import { prisma } from "../src/lib/prisma.js";
import { isStored, resetDb, signupUser, processVersion } from "./helpers.js";

describe("Deletion & Redaction", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("hard deletes document, versions, chunks, stored files, redacts citing answers, and scrubs citations", async () => {
    const user = await signupUser("del-doc@example.com");

    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Annual equipment stipend is $500 per year.", "utf8"), "stipend.txt");
    const docId = up.body.id as string;
    const v1Id = up.body.latestVersion.id as string;
    await processVersion(v1Id);
    expect(await isStored(user.id, v1Id)).toBe(true);

    const conv = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});
    const convId = conv.body.id as string;

    await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: "How much is the equipment stipend?" });

    const delRes = await request(app)
      .delete(`/api/documents/${docId}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies);
    expect(delRes.status).toBe(204);

    expect(await prisma.document.count({ where: { id: docId } })).toBe(0);
    expect(await prisma.documentVersion.count({ where: { documentId: docId } })).toBe(0);
    expect(await prisma.chunk.count({ where: { documentId: docId } })).toBe(0);
    expect(await isStored(user.id, v1Id)).toBe(false);

    const msgsRes = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set("Cookie", user.cookies);
    expect(msgsRes.status).toBe(200);
    const messages = msgsRes.body.messages as Array<{
      role: string;
      content: string;
      status: string;
      citations: Array<{
        quote: string | null;
        documentTitle: string | null;
        chunkId: string | null;
        sourceDeleted: boolean;
      }>;
    }>;

    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe("USER");
    expect(messages[0]?.content).toBe("How much is the equipment stipend?");

    expect(messages[1]?.role).toBe("ASSISTANT");
    expect(messages[1]?.status).toBe("REDACTED");
    expect(messages[1]?.content).toBe(
      "_This answer was removed because a source document was deleted._",
    );
    expect(messages[1]?.citations[0]).toMatchObject({
      quote: null,
      documentTitle: null,
      chunkId: null,
      sourceDeleted: true,
    });
  });

  it("blocks deleting current READY version, deletes SUPERSEDED version, and removes user files on account deletion", async () => {
    const user = await signupUser("del-ver@example.com", "password-12345");

    const v1Up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Equipment stipend v1 is $400.", "utf8"), "doc.txt");
    const docId = v1Up.body.id as string;
    const v1Id = v1Up.body.latestVersion.id as string;
    await processVersion(v1Id);

    // Cannot delete current READY version
    const blockRes = await request(app)
      .delete(`/api/documents/${docId}/versions/${v1Id}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies);
    expect(blockRes.status).toBe(409);

    const conv = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});
    const convId = conv.body.id as string;

    await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: "What is equipment stipend?" });

    const v2Up = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Equipment stipend v2 is $600.", "utf8"), "doc-v2.txt");
    const v2Id = v2Up.body.latestVersion.id as string;
    await processVersion(v2Id);

    // Delete SUPERSEDED v1 -> removes v1 file & redacts answer citing v1
    const delV1 = await request(app)
      .delete(`/api/documents/${docId}/versions/${v1Id}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies);
    expect(delV1.status).toBe(204);
    expect(await isStored(user.id, v1Id)).toBe(false);
    expect(await isStored(user.id, v2Id)).toBe(true);

    const msgsAfterV1Del = await request(app)
      .get(`/api/conversations/${convId}/messages`)
      .set("Cookie", user.cookies);
    expect(msgsAfterV1Del.body.messages[1]?.status).toBe("REDACTED");

    // Account deletion removes every object of the user
    expect(await isStored(user.id)).toBe(true);
    const accDel = await request(app)
      .delete("/api/auth/account")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ password: "password-12345" });
    expect(accDel.status).toBe(204);
    expect(await isStored(user.id)).toBe(false);
  });

  it("deletes a cited document while a new version is going live", async () => {
    const user = await signupUser("del-swap@example.com");
    const send = (method: "post" | "delete", path: string) =>
      request(app)[method](path).set("Origin", env.WEB_ORIGIN).set("Cookie", user.cookies);
    const up = await send("post", "/api/documents").attach(
      "file",
      Buffer.from("Annual equipment stipend is $500 per year.", "utf8"),
      "stipend.txt",
    );
    const docId = up.body.id as string;
    await processVersion(up.body.latestVersion.id as string);
    const conv = await send("post", "/api/conversations").send({});
    await send("post", `/api/conversations/${conv.body.id as string}/messages`).send({
      question: "How much is the equipment stipend?",
    });
    expect(await prisma.messageCitation.count({ where: { documentId: docId } })).toBeGreaterThan(0);

    // The swap's locks: the document, then the citations whose chunks it removes.
    let deleting: Promise<number> | undefined;
    const swap = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ${docId}::uuid FOR UPDATE`;
      deleting = send("delete", `/api/documents/${docId}`).then((res) => res.status);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await tx.chunk.deleteMany({ where: { documentId: docId } });
    });
    await expect(swap).resolves.toBeUndefined();
    expect(await deleting).toBe(204);
  });
});
