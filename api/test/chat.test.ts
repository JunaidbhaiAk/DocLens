import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockStreamAnswer, mockRewriteQuery } = vi.hoisted(() => ({
  mockStreamAnswer: vi.fn(
    async ({ onToken }: { onToken: (text: string) => void }) => {
      const answer = "Employees receive 15 days of annual leave [1].";
      onToken("Employees receive 15 days ");
      onToken("of annual leave [1].");
      return answer;
    },
  ),
  mockRewriteQuery: vi.fn(async (_history: unknown, q: string) => q),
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
  rewriteQuery: mockRewriteQuery,
  streamAnswer: mockStreamAnswer,
  summarizeVersionChanges: vi.fn(async (diffs: Array<{ id: string; fallbackTitle: string }>) =>
    diffs.map((d) => ({ id: d.id, title: d.fallbackTitle })),
  ),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { PROMPTS } from "../src/chat/prompts.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  const blocks = raw.split(/\r?\n\r?\n/).filter((b) => b.trim().length > 0);
  return blocks.map((block) => {
    let event = "message";
    let dataStr = "";
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataStr += line.slice(5).trim();
      }
    }
    return { event, data: dataStr ? JSON.parse(dataStr) : null };
  });
}

describe("Chat & Retrieval API", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("streams SSE token + final events with validated citations and sets conversation title", async () => {
    const user = await signupUser("chat@example.com");

    const upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach(
        "file",
        Buffer.from("# Leave\n\nEmployees receive 15 days of annual leave each year.", "utf8"),
        "handbook.md",
      );
    const versionId = upload.body.latestVersion.id as string;
    await runIngestionPipeline(versionId);

    const convRes = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});
    expect(convRes.status).toBe(201);
    const convId = convRes.body.id as string;

    const askRes = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: "How many days of annual leave do employees receive?" });

    expect(askRes.status).toBe(200);
    expect(askRes.headers["content-type"]).toContain("text/event-stream");

    const events = parseSseEvents(askRes.text);
    const statusEvents = events.filter((e) => e.event === "status");
    const tokenEvents = events.filter((e) => e.event === "token");
    const finalEvent = events.find((e) => e.event === "final");

    expect(statusEvents.map((e) => (e.data as { stage: string }).stage)).toEqual([
      "searching",
      "found",
      "writing",
      "verifying",
    ]);
    expect(tokenEvents.length).toBeGreaterThanOrEqual(2);
    expect(finalEvent).toBeDefined();
    expect(finalEvent?.data).toMatchObject({
      status: "COMPLETE",
      content: "Employees receive 15 days of annual leave [1].",
    });
    const citations = (finalEvent?.data as { citations: Array<{ marker: number; documentTitle: string }> })
      .citations;
    expect(citations).toHaveLength(1);
    expect(citations[0]?.marker).toBe(1);
    expect(citations[0]?.documentTitle).toBe("handbook");

    const listConvs = await request(app).get("/api/conversations").set("Cookie", user.cookies);
    expect(listConvs.body.conversations[0]?.title).toBe(
      "How many days of annual leave do employees receive?",
    );
  });

  it("returns friendly message without LLM call when no ready documents exist and rejects >2000 char questions", async () => {
    const user = await signupUser("nodocs@example.com");

    const convRes = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});
    const convId = convRes.body.id as string;

    const longRes = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: "a".repeat(2001) });
    expect(longRes.status).toBe(400);
    expect(longRes.body.error.code).toBe("QUESTION_TOO_LONG");

    const askRes = await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question: "What is the policy?" });
    expect(askRes.status).toBe(200);
    expect(mockStreamAnswer).not.toHaveBeenCalled();

    const events = parseSseEvents(askRes.text);
    const finalEvent = events.find((e) => e.event === "final");
    expect(finalEvent?.data).toMatchObject({
      status: "NOT_FOUND",
      content: "Upload a document first, or wait for it to finish processing.",
    });
  });

  it("instructs answer prompt to show cited calculations using only source numbers", () => {
    expect(PROMPTS.answer).toContain("simple arithmetic");
    expect(PROMPTS.answer).toContain("Never state a calculated number on its own");
    expect(PROMPTS.answer).toContain("cite the source of each input number");
  });
});
