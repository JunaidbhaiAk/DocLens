import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/embeddings.js", async () => {
  const { fakeEmbedText, fakeEmbedAlt } = await import("./fakes.js");
  return {
    embedDocuments: vi.fn(async (texts: string[]) => ({
      primary: texts.map(fakeEmbedText),
      alt: texts.map(fakeEmbedAlt),
    })),
    embedQuery: vi.fn(async (text: string) => ({
      column: "embedding" as const,
      vector: fakeEmbedText(text),
    })),
    l2Normalize: (vec: number[]) => vec,
  };
});

vi.mock("../src/lib/llm.js", () => ({
  generateOverview: vi.fn(async () => null),
  transcribePage: vi.fn(async () => ({ text: "text", provider: "gemini" as const })),
  rewriteQuery: vi.fn(async (_history: unknown, q: string) => q),
  streamAnswer: vi.fn(async ({ onToken }: { onToken: (text: string) => void }) => {
    const answer = "Employees receive 15 days of annual leave [1].";
    onToken(answer);
    return answer;
  }),
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { createApp } from "../src/app.js";
import { createChatApp } from "../src/chatApp.js";
import { env } from "../src/env.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

describe("Separate chat service split (TECH-10 PR 2)", () => {
  const apiOnly = createApp({ chatRoutesEnabled: false });
  const chatServiceA = createChatApp();
  const chatServiceB = createChatApp();

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("mounts only health and /api/conversations on createChatApp()", async () => {
    const health = await request(chatServiceA).get("/api/health");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ ok: true });

    expect((await request(chatServiceA).get("/api/auth/me")).status).toBe(404);
    expect((await request(chatServiceA).get("/api/documents")).status).toBe(404);
    expect((await request(chatServiceA).get("/api/dates")).status).toBe(404);

    // Unauthenticated chat route still enforces auth (401, not 404).
    expect((await request(chatServiceA).get("/api/conversations")).status).toBe(401);
  });

  it("omits /api/conversations on createApp({ chatRoutesEnabled: false })", async () => {
    const user = await signupUser("split@example.com");

    expect((await request(apiOnly).get("/api/health")).status).toBe(200);
    expect((await request(apiOnly).get("/api/auth/me").set("Cookie", user.cookies)).status).toBe(
      200,
    );
    expect((await request(apiOnly).get("/api/documents").set("Cookie", user.cookies)).status).toBe(
      200,
    );
    expect(
      (await request(apiOnly).get("/api/conversations").set("Cookie", user.cookies)).status,
    ).toBe(404);
  });

  it("lets two independent chat app instances share conversations and stop state", async () => {
    const user = await signupUser("twins@example.com");

    const created = await request(chatServiceA)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});
    expect(created.status).toBe(201);
    const convId = created.body.id as string;

    const listedFromB = await request(chatServiceB)
      .get("/api/conversations")
      .set("Cookie", user.cookies);
    expect(listedFromB.status).toBe(200);
    expect(listedFromB.body.conversations[0]?.id).toBe(convId);

    const msg = await prisma.message.create({
      data: { conversationId: convId, userId: user.id, role: "USER", content: "q", status: "COMPLETE" },
    });
    const stream = await prisma.answerStream.create({
      data: {
        userId: user.id,
        conversationId: convId,
        userMessageId: msg.id,
        status: "RUNNING",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const stopFromB = await request(chatServiceB)
      .post(`/api/conversations/${convId}/streams/${stream.id}/stop`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies);
    expect(stopFromB.status).toBe(202);

    const updated = await prisma.answerStream.findUniqueOrThrow({ where: { id: stream.id } });
    expect(updated.cancelRequested).toBe(true);
  });

  it("keeps default createApp() serving /api/conversations for single-process dev and tests", async () => {
    const user = await signupUser("default-app@example.com");
    const defaultApp = createApp();
    const res = await request(defaultApp).get("/api/conversations").set("Cookie", user.cookies);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ conversations: [] });
  });
});
