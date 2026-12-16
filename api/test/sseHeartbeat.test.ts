import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockStreamAnswer } = vi.hoisted(() => ({
  // A slow first token: the stream would be silent for this long without the heartbeat.
  mockStreamAnswer: vi.fn(async ({ onToken }: { onToken: (text: string) => void }) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const answer = "Employees receive 15 days of annual leave [1].";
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
  rewriteQuery: vi.fn(async (_history: unknown, q: string) => q),
  streamAnswer: mockStreamAnswer,
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

describe("SSE heartbeat", () => {
  const mutableEnv = env as unknown as { SSE_HEARTBEAT_MS: number };
  const original = env.SSE_HEARTBEAT_MS;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mutableEnv.SSE_HEARTBEAT_MS = 30;
  });

  afterAll(async () => {
    mutableEnv.SSE_HEARTBEAT_MS = original;
    await resetDb();
    await prisma.$disconnect();
  });

  it("keeps a slow answer stream alive with comment lines and still ends with final", async () => {
    const user = await signupUser("heartbeat@example.com");
    const upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("# Leave\n\nEmployees receive 15 days of annual leave.", "utf8"), "h.md");
    await runIngestionPipeline(upload.body.latestVersion.id as string);
    const conv = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});

    const res = await request(app)
      .post(`/api/conversations/${conv.body.id as string}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: "How many days of annual leave?" });

    const blocks = res.text.split(/\r?\n\r?\n/).filter((b) => b.trim().length > 0);
    expect(blocks.some((b) => b === ": keep-alive")).toBe(true);
    // Heartbeats are pure comment blocks: no event/data line ever rides along with them.
    for (const b of blocks.filter((x) => x.startsWith(":"))) {
      expect(b).not.toMatch(/^(event|data):/m);
    }
    expect(blocks.some((b) => b.startsWith("event: final"))).toBe(true);
  });
});
