import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

type MockStreamFn = (params: {
  onToken: (text: string) => void;
  signal?: AbortSignal;
}) => Promise<string>;

const { mockStreamAnswer } = vi.hoisted(() => ({
  mockStreamAnswer: vi.fn<MockStreamFn>(),
}));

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
  streamAnswer: mockStreamAnswer,
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { STREAM_STALE_MS } from "../src/chat/streamConstants.js";
import { waitForActiveStreams } from "../src/chat/streamRegistry.js";
import { drainServer } from "../src/chat/drainServer.js";
import { closeStreamSignals } from "../src/chat/streamSignals.js";
import { env } from "../src/env.js";
import { prisma } from "../src/lib/prisma.js";
import { processVersion, resetDb, signupUser } from "./helpers.js";

const FILE_TEXT = "# Leave\n\nEmployees receive 15 days of annual leave each year.";
const QUESTION = "How many days of annual leave?";

type Session = Awaited<ReturnType<typeof signupUser>>;

async function uploadReady(user: Session, path = "/api/documents", text = FILE_TEXT) {
  const res = await request(app)
    .post(path)
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .attach("file", Buffer.from(text, "utf8"), "handbook.md");
  const versionId = res.body.latestVersion.id as string;
  await processVersion(versionId);
  return { documentId: res.body.id as string, versionId };
}

async function createConversation(user: Session): Promise<string> {
  const conv = await request(app)
    .post("/api/conversations")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .send({});
  return conv.body.id as string;
}

function remove(user: Session, path: string) {
  return request(app).delete(path).set("Origin", env.WEB_ORIGIN).set("Cookie", user.cookies);
}

async function addStream(
  userId: string,
  conversationId: string,
  data: { status: string; heartbeatAt?: Date },
): Promise<string> {
  const message = await prisma.message.create({
    data: { conversationId, userId, role: "USER", content: "q", status: "COMPLETE" },
  });
  const row = await prisma.answerStream.create({
    data: {
      userId,
      conversationId,
      userMessageId: message.id,
      content: "15 days of annual leave",
      expiresAt: new Date(Date.now() + 60_000),
      ...data,
    },
  });
  return row.id;
}

async function streamExists(id: string): Promise<boolean> {
  return (await prisma.answerStream.count({ where: { id } })) === 1;
}

function answerThatWaitsForAbort(onStart: () => void): MockStreamFn {
  return ({ onToken, signal }) =>
    new Promise<string>((_resolve, reject) => {
      signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
      onToken("Employees receive 15 days");
      onStart();
    });
}

describe("Answer stream copies are removed with their source (TECH-10)", () => {
  beforeEach(async () => {
    await waitForActiveStreams(5_000);
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await waitForActiveStreams(5_000);
    await closeStreamSignals();
    await resetDb();
    await prisma.$disconnect();
  });

  it("removes a finished answer's copy when its document is deleted", async () => {
    const user = await signupUser("copy@example.com");
    const { documentId } = await uploadReady(user);
    const conversationId = await createConversation(user);
    mockStreamAnswer.mockImplementationOnce(async ({ onToken }) => {
      const answer = "Employees receive 15 days of annual leave each year [1].";
      onToken(answer);
      return answer;
    });
    await request(app)
      .post(`/api/conversations/${conversationId}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: QUESTION });
    const before = await prisma.answerStream.findFirstOrThrow({ where: { userId: user.id } });
    expect(before.status).toBe("COMPLETED");
    expect(JSON.stringify(before.finalPayload)).toContain("15 days");

    expect((await remove(user, `/api/documents/${documentId}`)).status).toBeLessThan(300);

    expect(await prisma.answerStream.count({ where: { userId: user.id } })).toBe(0);
  });

  it("keeps a running answer and other users' copies, and removes one left by a crash", async () => {
    const user = await signupUser("owner-copy@example.com");
    const other = await signupUser("other-copy@example.com");
    const { documentId } = await uploadReady(user);
    const conversationId = await createConversation(user);
    const running = await addStream(user.id, conversationId, { status: "RUNNING" });
    const crashed = await addStream(user.id, conversationId, {
      status: "RUNNING",
      heartbeatAt: new Date(Date.now() - STREAM_STALE_MS - 1_000),
    });
    const foreign = await addStream(other.id, await createConversation(other), {
      status: "COMPLETED",
    });

    await remove(user, `/api/documents/${documentId}`);

    expect(await streamExists(running)).toBe(true);
    expect(await streamExists(crashed)).toBe(false);
    expect(await streamExists(foreign)).toBe(true);
  });

  it("removes the copies when only an old version is deleted", async () => {
    const user = await signupUser("version-copy@example.com");
    const { documentId, versionId } = await uploadReady(user);
    await uploadReady(user, `/api/documents/${documentId}/versions`, `${FILE_TEXT} Updated.`);
    const finished = await addStream(user.id, await createConversation(user), {
      status: "COMPLETED",
    });

    const res = await remove(user, `/api/documents/${documentId}/versions/${versionId}`);

    expect(res.status).toBeLessThan(300);
    expect(await streamExists(finished)).toBe(false);
  });

  it("interrupts a long answer within the grace time, tells the reader, and keeps no text", async () => {
    const user = await signupUser("drain@example.com");
    await uploadReady(user);
    const conversationId = await createConversation(user);
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockStreamAnswer.mockImplementationOnce(answerThatWaitsForAbort(() => started()));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const reply = fetch(`http://127.0.0.1:${port}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: env.WEB_ORIGIN,
        Cookie: user.cookies.join("; "),
      },
      body: JSON.stringify({ question: QUESTION }),
    }).then((res) => res.text());
    await ready;

    const startedAt = Date.now();
    expect(await drainServer(server, 500)).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(5_000);

    const body = await reply;
    expect(body).toContain("INTERRUPTED");
    expect(body).not.toContain("event: stopped");
    const row = await prisma.answerStream.findFirstOrThrow({ where: { userId: user.id } });
    expect(row).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED", content: "" });
  });

  it("drains at once when nothing is running", async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    expect(await drainServer(server, 5_000)).toBe(false);
  });

  it("keeps no text of a stopped answer", async () => {
    const user = await signupUser("stopped-copy@example.com");
    await uploadReady(user);
    const conversationId = await createConversation(user);
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockStreamAnswer.mockImplementationOnce(answerThatWaitsForAbort(() => started()));
    const reply = request(app)
      .post(`/api/conversations/${conversationId}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: QUESTION })
      .then((res) => res.text);
    await ready;
    const { id } = await prisma.answerStream.findFirstOrThrow({ where: { userId: user.id } });

    await request(app)
      .post(`/api/conversations/${conversationId}/streams/${id}/stop`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies);
    expect(await reply).toContain("event: stopped");

    const row = await prisma.answerStream.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: "STOPPED", content: "", stages: [] });
  });
});
