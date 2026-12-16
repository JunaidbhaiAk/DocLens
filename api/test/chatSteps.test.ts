import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockStreamAnswer, mockRewriteQuery } = vi.hoisted(() => ({
  mockStreamAnswer: vi.fn(async ({ onToken }: { onToken: (text: string) => void }) => {
    const answer = "Employees receive 15 days of annual leave [1].";
    onToken(answer);
    return answer;
  }),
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
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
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

type StatusData = { stage: string; text: string; detail?: Record<string, unknown> };

function statusOf(events: Array<{ event: string; data: unknown }>): StatusData[] {
  return events.filter((e) => e.event === "status").map((e) => e.data as StatusData);
}

async function setup(email: string) {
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
  await runIngestionPipeline(upload.body.latestVersion.id as string);
  const conv = await request(app)
    .post("/api/conversations")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .send({});
  const ask = (question: string) =>
    request(app)
      .post(`/api/conversations/${conv.body.id as string}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({ question });
  return { ask };
}

describe("Chat status steps (UI-01)", () => {
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("first question emits searching, found, writing, verifying, then final", async () => {
    const { ask } = await setup("steps1@example.com");
    const res = await ask("How many days of annual leave do employees receive?");
    const events = parseSseEvents(res.text);
    const statuses = statusOf(events);

    expect(statuses.map((s) => s.stage)).toEqual(["searching", "found", "writing", "verifying"]);
    const lastStatusIdx = events.map((e) => e.event).lastIndexOf("status");
    expect(events.findIndex((e) => e.event === "final")).toBeGreaterThan(lastStatusIdx);

    const found = statuses[1]?.detail as {
      passages: number;
      documents: Array<{ id: string; title: string }>;
      pages: Array<{ documentId: string; title: string; page: number | null }>;
    };
    expect(found.passages).toBeGreaterThan(0);
    expect(found.documents).toHaveLength(1);
    expect(found.documents[0]?.title).toBe("handbook");
    expect(found.pages.length).toBeLessThanOrEqual(6);
    expect(found.pages[0]?.documentId).toBe(found.documents[0]?.id);

    // Security: passage text must never travel in status events.
    for (const raw of res.text.split(/\r?\n\r?\n/).filter((b) => b.includes("event: status"))) {
      expect(raw).not.toContain('"content"');
      expect(raw).not.toContain("sectionPath");
      expect(raw).not.toContain("annual leave each year");
    }
  });

  it("follow-up emits understanding first, with the rewritten query", async () => {
    const { ask } = await setup("steps2@example.com");
    await ask("How many days of annual leave do employees receive?");

    mockRewriteQuery.mockImplementationOnce(async () => "annual leave days " + "x".repeat(300));
    const res = await ask("and for contractors?");
    const statuses = statusOf(parseSseEvents(res.text));

    expect(statuses.map((s) => s.stage)).toEqual([
      "understanding",
      "searching",
      "found",
      "writing",
      "verifying",
    ]);
    const query = statuses[0]?.detail?.query as string;
    expect(query.startsWith("annual leave days")).toBe(true);
    expect(query.length).toBe(200);
  });

  it("not found emits searching then notFound, before the not-found token and final", async () => {
    // A library this small is read whole (TECH-06 F4); lower the cap so the threshold gate runs.
    const mutableEnv = env as unknown as { SMALL_SCOPE_MAX_TOKENS: number };
    const origCap = env.SMALL_SCOPE_MAX_TOKENS;
    mutableEnv.SMALL_SCOPE_MAX_TOKENS = 1;
    const { ask } = await setup("steps3@example.com");
    const res = await ask("zebra quantum giraffe volcano");
    mutableEnv.SMALL_SCOPE_MAX_TOKENS = origCap;
    const events = parseSseEvents(res.text);

    expect(events.map((e) => e.event)).toEqual(["status", "status", "token", "final"]);
    const statuses = statusOf(events);
    expect(statuses.map((s) => s.stage)).toEqual(["searching", "notFound"]);
    expect(statuses[1]?.detail).toEqual({ documentsSearched: 1 });
    expect(mockStreamAnswer).not.toHaveBeenCalled();
    expect(events[3]?.data).toMatchObject({ status: "NOT_FOUND" });
  });
});
