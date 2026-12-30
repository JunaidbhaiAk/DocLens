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
import { sweepExpiredAnswerStreams } from "../src/chat/streamQueries.js";
import { waitForActiveStreams } from "../src/chat/streamRegistry.js";
import { closeStreamSignals } from "../src/chat/streamSignals.js";
import { env } from "../src/env.js";
import { prisma } from "../src/lib/prisma.js";
import { valkey } from "../src/lib/valkey.js";
import { processVersion, resetDb, signupUser } from "./helpers.js";

function parseSse(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  return raw
    .split(/\r?\n\r?\n/)
    .filter((b) => b.trim().length > 0 && !b.trim().startsWith(":"))
    .map((block) => {
      let event = "message";
      let dataStr = "";
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
      }
      return { event, data: dataStr ? (JSON.parse(dataStr) as Record<string, unknown>) : {} };
    });
}

function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function setupDocAndConv(email: string) {
  const user = await signupUser(email);
  const upload = await request(app)
    .post("/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .attach(
      "file",
      Buffer.from("# Leave\n\nEmployees receive 15 days of annual leave each year.", "utf8"),
      "handbook.md",
    );
  await processVersion(upload.body.latestVersion.id as string);
  const conv = await request(app)
    .post("/api/conversations")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .send({});
  return { user, conversationId: conv.body.id as string };
}

describe("Resumable chat streams (TECH-10 PR 1)", () => {
  const mutableEnv = env as unknown as { STREAM_FLUSH_MS: number };
  const originalFlushMs = env.STREAM_FLUSH_MS;

  beforeEach(async () => {
    await waitForActiveStreams(5_000);
    await resetDb();
    vi.clearAllMocks();
    mutableEnv.STREAM_FLUSH_MS = 20;
  });

  afterAll(async () => {
    mutableEnv.STREAM_FLUSH_MS = originalFlushMs;
    await waitForActiveStreams(5_000);
    await closeStreamSignals();
    await resetDb();
    await prisma.$disconnect();
  });

  it("keeps generating after socket disconnect and saves the completed answer", async () => {
    const { user, conversationId } = await setupDocAndConv("disconnect@example.com");
    let releaseToken2!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseToken2 = resolve;
    });
    mockStreamAnswer.mockImplementationOnce(async ({ onToken }) => {
      onToken("Employees receive 15 days ");
      await gate;
      onToken("of annual leave [1].");
      return "Employees receive 15 days of annual leave [1].";
    });

    const srv = await startServer();
    try {
      const streamId = await new Promise<string>((resolve, reject) => {
        const body = JSON.stringify({ question: "How many days of annual leave?" });
        const req = http.request(
          `${srv.url}/api/conversations/${conversationId}/messages`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
              Origin: env.WEB_ORIGIN,
              Cookie: user.cookies.join("; "),
            },
          },
          (res) => {
            const headerId = res.headers["x-stream-id"];
            let buf = "";
            res.on("data", (chunk: Buffer) => {
              buf += chunk.toString("utf8");
              if (buf.includes("Employees receive 15 days")) {
                req.destroy();
                resolve(typeof headerId === "string" ? headerId : "");
              }
            });
            res.on("error", reject);
          },
        );
        req.on("error", () => undefined);
        req.write(body);
        req.end();
      });

      expect(streamId).toMatch(/^[0-9a-f-]{36}$/i);
      const active = await request(app)
        .get(`/api/conversations/${conversationId}/streams/active`)
        .set("Cookie", user.cookies);
      expect(active.status).toBe(200);
      expect(active.body.stream).toMatchObject({ streamId, status: "RUNNING" });

      releaseToken2();
      await waitForActiveStreams(5_000);

      const streamRow = await prisma.answerStream.findUniqueOrThrow({ where: { id: streamId } });
      expect(streamRow.status).toBe("COMPLETED");

      const messages = await request(app)
        .get(`/api/conversations/${conversationId}/messages`)
        .set("Cookie", user.cookies);
      const assistant = (messages.body.messages as Array<{ role: string; status: string; content: string }>).find(
        (m) => m.role === "ASSISTANT",
      );
      expect(assistant).toMatchObject({
        status: "COMPLETE",
        content: "Employees receive 15 days of annual leave [1].",
      });

      const activeAfter = await request(app)
        .get(`/api/conversations/${conversationId}/streams/active`)
        .set("Cookie", user.cookies);
      expect(activeAfter.body.stream).toBeNull();
    } finally {
      await srv.close();
    }
  });

  it("resumes from exact char and stage offsets without duplicating tokens", async () => {
    const { user, conversationId } = await setupDocAndConv("resume@example.com");
    const firstPart = "Employees receive 15 days ";
    const secondPart = "of annual leave [1].";
    let releaseSecond!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    mockStreamAnswer.mockImplementationOnce(async ({ onToken }) => {
      onToken(firstPart);
      await gate;
      onToken(secondPart);
      return firstPart + secondPart;
    });

    const srv = await startServer();
    try {
      const { streamId, stagesSeen } = await new Promise<{ streamId: string; stagesSeen: number }>(
        (resolve, reject) => {
          const body = JSON.stringify({ question: "How many days of annual leave?" });
          const req = http.request(
            `${srv.url}/api/conversations/${conversationId}/messages`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
                Origin: env.WEB_ORIGIN,
                Cookie: user.cookies.join("; "),
              },
            },
            (res) => {
              let buf = "";
              res.on("data", (chunk: Buffer) => {
                buf += chunk.toString("utf8");
                if (buf.includes(firstPart)) {
                  const events = parseSse(buf);
                  const streamEvt = events.find((e) => e.event === "stream");
                  const stagesSeenCount = events.filter((e) => e.event === "status").length;
                  req.destroy();
                  resolve({
                    streamId: String(streamEvt?.data.streamId ?? ""),
                    stagesSeen: stagesSeenCount,
                  });
                }
              });
              res.on("error", reject);
            },
          );
          req.on("error", () => undefined);
          req.write(body);
          req.end();
        },
      );

      // Wait briefly so token 1 flushes, then release token 2 while reconnect follows live.
      setTimeout(() => releaseSecond(), 100);
      const resumed = await request(app)
        .get(
          `/api/conversations/${conversationId}/streams/${streamId}?from=${firstPart.length}&stageFrom=${stagesSeen}`,
        )
        .set("Cookie", user.cookies);
      expect(resumed.status).toBe(200);

      const events = parseSse(resumed.text);
      const tokens = events.filter((e) => e.event === "token").map((e) => String(e.data.text));
      expect(tokens.join("")).toBe(secondPart);
      expect(events.filter((e) => e.event === "status").map((e) => e.data.stage)).toEqual([
        "verifying",
      ]);
      expect(events.find((e) => e.event === "final")?.data).toMatchObject({
        status: "COMPLETE",
        content: firstPart + secondPart,
      });

      // Privacy: Valkey must never contain answer text.
      if (valkey.status === "ready") {
        const keys = await valkey.keys("doclens:stream*");
        expect(keys).toEqual([]);
      }
    } finally {
      await srv.close();
    }
  });

  it("cancels generation via explicit stop endpoint and saves no assistant message", async () => {
    const { user, conversationId } = await setupDocAndConv("stop@example.com");
    let aborted = false;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockStreamAnswer.mockImplementationOnce(async ({ signal }) => {
      started();
      return await new Promise<string>((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    });

    const srv = await startServer();
    try {
      const streamId = await new Promise<string>((resolve) => {
        const body = JSON.stringify({ question: "How many days of annual leave?" });
        const req = http.request(
          `${srv.url}/api/conversations/${conversationId}/messages`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
              Origin: env.WEB_ORIGIN,
              Cookie: user.cookies.join("; "),
            },
          },
          (res) => {
            const id = String(res.headers["x-stream-id"] ?? "");
            res.on("data", () => undefined);
            resolve(id);
          },
        );
        req.on("error", () => undefined);
        req.write(body);
        req.end();
      });

      await ready;
      const stopRes = await request(app)
        .post(`/api/conversations/${conversationId}/streams/${streamId}/stop`)
        .set("Origin", env.WEB_ORIGIN)
        .set("Cookie", user.cookies);
      expect(stopRes.status).toBe(202);
      expect(stopRes.body).toEqual({ ok: true });

      await waitForActiveStreams(5_000);
      expect(aborted).toBe(true);

      const follow = await request(app)
        .get(`/api/conversations/${conversationId}/streams/${streamId}`)
        .set("Cookie", user.cookies);
      expect(parseSse(follow.text).some((e) => e.event === "stopped")).toBe(true);
      expect(await prisma.message.count({ where: { conversationId, role: "ASSISTANT" } })).toBe(0);
    } finally {
      await srv.close();
    }
  });

  it("isolates stream endpoints per user (404 for another user)", async () => {
    const { user: alice, conversationId } = await setupDocAndConv("alice-s4@example.com");
    const bob = await signupUser("bob-s4@example.com");
    const msg = await prisma.message.create({
      data: { conversationId, userId: alice.id, role: "USER", content: "q", status: "COMPLETE" },
    });
    const stream = await prisma.answerStream.create({
      data: {
        userId: alice.id,
        conversationId,
        userMessageId: msg.id,
        status: "RUNNING",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    expect(
      (
        await request(app)
          .get(`/api/conversations/${conversationId}/streams/active`)
          .set("Cookie", bob.cookies)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`/api/conversations/${conversationId}/streams/${stream.id}`)
          .set("Cookie", bob.cookies)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/api/conversations/${conversationId}/streams/${stream.id}/stop`)
          .set("Origin", env.WEB_ORIGIN)
          .set("Cookie", bob.cookies)
      ).status,
    ).toBe(404);
  });

  it("marks stale running streams INTERRUPTED and sweeps expired terminal rows", async () => {
    const { user, conversationId } = await setupDocAndConv("stale@example.com");
    const msg = await prisma.message.create({
      data: { conversationId, userId: user.id, role: "USER", content: "q", status: "COMPLETE" },
    });
    const stale = await prisma.answerStream.create({
      data: {
        userId: user.id,
        conversationId,
        userMessageId: msg.id,
        status: "RUNNING",
        heartbeatAt: new Date(Date.now() - STREAM_STALE_MS - 10_000),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const expired = await prisma.answerStream.create({
      data: {
        userId: user.id,
        conversationId,
        userMessageId: msg.id,
        status: "COMPLETED",
        expiresAt: new Date(Date.now() - 1_000),
      },
    });
    const fresh = await prisma.answerStream.create({
      data: {
        userId: user.id,
        conversationId,
        userMessageId: msg.id,
        status: "RUNNING",
        heartbeatAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const active = await request(app)
      .get(`/api/conversations/${conversationId}/streams/active`)
      .set("Cookie", user.cookies);
    expect(active.status).toBe(200);
    expect(active.body.stream).toMatchObject({ streamId: fresh.id });

    const staleRes = await request(app)
      .get(`/api/conversations/${conversationId}/streams/${stale.id}`)
      .set("Cookie", user.cookies);
    expect(parseSse(staleRes.text).find((e) => e.event === "error")?.data).toMatchObject({
      code: "INTERRUPTED",
    });

    await sweepExpiredAnswerStreams();
    expect(await prisma.answerStream.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await prisma.answerStream.findUnique({ where: { id: fresh.id } })).not.toBeNull();
  });
});
