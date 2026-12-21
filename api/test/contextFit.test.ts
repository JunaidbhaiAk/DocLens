import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockStreamAnswer } = vi.hoisted(() => ({ mockStreamAnswer: vi.fn() }));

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
import { fitContext } from "../src/chat/contextFit.js";
import type { RetrievedChunk } from "../src/chat/retrieval.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { logger } from "../src/lib/logger.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

function chunk(n: number, chars: number): RetrievedChunk {
  return {
    chunkId: `c${n}`,
    documentId: "d1",
    versionId: "v1",
    documentTitle: "Doc",
    versionNumber: 1,
    content: "x".repeat(chars),
    sectionPath: null,
    pageStart: 1,
    pageEnd: 1,
  };
}

const turn = (role: "USER" | "ASSISTANT", chars: number) => ({ role, content: "h".repeat(chars) });

describe("TECH-06 F12: fitContext (pure)", () => {
  it("keeps everything when it already fits", () => {
    const fit = fitContext({ chunks: [chunk(1, 400), chunk(2, 400)], history: [turn("USER", 40)], question: "why?", maxTokens: 6000 });
    expect(fit?.trimmedSources).toBe(0);
    expect(fit?.trimmedTurns).toBe(0);
    expect(fit?.chunks).toHaveLength(2);
  });

  it("drops the lowest-ranked sources first and renumbers markers from the kept list", () => {
    const chunks = [chunk(1, 1200), chunk(2, 1200), chunk(3, 1200), chunk(4, 1200)];
    const fit = fitContext({ chunks, history: [], question: "why?", maxTokens: 700 });

    expect(fit?.chunks.map((c) => c.chunkId)).toEqual(["c1", "c2"]);
    expect(fit?.trimmedSources).toBe(2);
    const ids = [...(fit?.sourcesBlock.matchAll(/<source id="(\d+)"/g) ?? [])].map((m) => Number(m[1]));
    expect(ids).toEqual([1, 2]);
    expect(fit?.totalTokens).toBeLessThanOrEqual(700);
  });

  it("drops old history before evidence, keeping the latest exchange while sources fit", () => {
    const history = [turn("USER", 800), turn("ASSISTANT", 800), turn("USER", 200), turn("ASSISTANT", 200)];
    // Two sources (~600 tokens) + latest exchange (100) fit 750; the two old turns (400) do not.
    const fit = fitContext({ chunks: [chunk(1, 1200), chunk(2, 1200)], history, question: "why?", maxTokens: 750 });

    expect(fit?.chunks).toHaveLength(2);
    expect(fit?.trimmedSources).toBe(0);
    expect(fit?.trimmedTurns).toBe(2);
    expect(fit?.history.map((t) => t.content.length)).toEqual([200, 200]);
    expect(fit?.totalTokens).toBeLessThanOrEqual(750);
  });

  it("then drops sources down to the best one, and the latest exchange last", () => {
    const history = [turn("USER", 800), turn("ASSISTANT", 800), turn("USER", 800), turn("ASSISTANT", 100)];
    const fit = fitContext({ chunks: [chunk(1, 1200), chunk(2, 1200)], history, question: "why?", maxTokens: 700 });

    expect(fit?.chunks).toHaveLength(1);
    expect(fit?.trimmedSources).toBe(1);
    // The 4 turns cannot all stay; the oldest go first, and the history never starts with a reply.
    expect(fit?.trimmedTurns).toBeGreaterThan(0);
    expect(fit?.history[0]?.role).not.toBe("ASSISTANT");
    expect(fit?.totalTokens).toBeLessThanOrEqual(700);
  });

  it("is null only when the best source plus the question alone do not fit", () => {
    expect(fitContext({ chunks: [chunk(1, 4000)], history: [], question: "why?", maxTokens: 500 })).toBeNull();
    expect(
      fitContext({ chunks: [chunk(1, 400)], history: [turn("USER", 9000)], question: "why?", maxTokens: 500 }),
    ).not.toBeNull();
  });
});

function parseSse(raw: string) {
  return raw
    .split(/\r?\n\r?\n/)
    .filter((b) => b.trim())
    .map((block) => {
      let event = "message";
      let data = "";
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      return { event, data: data ? (JSON.parse(data) as Record<string, unknown>) : null };
    });
}

describe("TECH-06 F12: chat trims instead of refusing", () => {
  const mutableEnv = env as unknown as { MAX_CONTEXT_TOKENS: number };
  const origMax = env.MAX_CONTEXT_TOKENS;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mutableEnv.MAX_CONTEXT_TOKENS = origMax;
    mockStreamAnswer.mockImplementation(async ({ onToken }: { onToken: (t: string) => void }) => {
      onToken("The alpha clause applies [1].");
      return "The alpha clause applies [1].";
    });
  });

  afterAll(async () => {
    mutableEnv.MAX_CONTEXT_TOKENS = origMax;
    await resetDb();
    await prisma.$disconnect();
  });

  async function setup(email: string) {
    const user = await signupUser(email);
    const body = ["alpha", "bravo", "charlie"]
      .map((w) => `# Section ${w}\n\n${`The ${w} clause applies to every employee in the company. `.repeat(18)}`)
      .join("\n\n");
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from(body, "utf8"), "clauses.md");
    await runIngestionPipeline(up.body.latestVersion.id as string);
    const conv = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .send({});
    return (question: string) =>
      request(app)
        .post(`/api/conversations/${conv.body.id as string}/messages`)
        .set("Origin", env.WEB_ORIGIN)
        .set("Cookie", user.cookies)
        .send({ question });
  }

  it("an over-budget case trims the weakest sources and still answers, with contiguous markers", async () => {
    const ask = await setup("fit1@example.com");
    const info = vi.spyOn(logger, "info");

    // Three sections of ~330 tokens each; 700 fits two of them but not all three.
    mutableEnv.MAX_CONTEXT_TOKENS = 700;
    const res = await ask("alpha clause");

    expect(mockStreamAnswer).toHaveBeenCalledTimes(1);
    const call = mockStreamAnswer.mock.calls[0]?.[0] as { sourcesBlock: string };
    const ids = [...call.sourcesBlock.matchAll(/<source id="(\d+)"/g)].map((m) => Number(m[1]));
    expect(ids).toEqual([1, 2]);
    const events = parseSse(res.text);
    expect(events.find((e) => e.event === "error")).toBeUndefined();
    expect(events.find((e) => e.event === "final")?.data).toMatchObject({ status: "COMPLETE" });

    const completed = info.mock.calls.find((c) => c[1] === "Chat answer completed")?.[0] as
      | { trimmedSources: number; trimmedTurns: number; chunkCount: number }
      | undefined;
    expect(completed).toMatchObject({ trimmedSources: 1, trimmedTurns: 0, chunkCount: 2 });
    info.mockRestore();
  });

  it("the impossible case (best source plus question do not fit) still errors", async () => {
    const ask = await setup("fit2@example.com");
    mutableEnv.MAX_CONTEXT_TOKENS = 20;

    const res = await ask("alpha clause");

    expect(mockStreamAnswer).not.toHaveBeenCalled();
    expect(parseSse(res.text).find((e) => e.event === "error")?.data).toMatchObject({
      code: "CONTEXT_TOO_LARGE",
    });
  });
});
