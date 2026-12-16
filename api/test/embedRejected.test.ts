import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockEmbedContent } = vi.hoisted(() => ({ mockEmbedContent: vi.fn() }));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({ models: { embedContent: mockEmbedContent } })),
}));

// Only the text-generation calls are faked; embeddings.ts (the code under test) is real.
vi.mock("../src/lib/llm.js", () => ({
  withProviderRetry: async <T>(fn: () => Promise<T>) => fn(),
  generateOverview: vi.fn(async () => null),
  transcribePage: vi.fn(async () => ({ text: "text", provider: "gemini" as const })),
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { embedDocuments, embedDocumentsWith } from "../src/lib/embeddings.js";
import { OpenAiHttpError } from "../src/lib/openaiCompat.js";
import { prisma } from "../src/lib/prisma.js";
import { isDown, resetProviderHealth } from "../src/lib/providerHealth.js";
import {
  isContentRejectedError,
  isRetryableAsyncError,
  isRetryableProviderError,
  shouldFallback,
} from "../src/lib/retryPolicy.js";
import { resetDb, signupUser } from "./helpers.js";

const BAD = "REJECTME";
const mutableEnv = env as unknown as Record<string, string | number>;
const keys = ["GEMINI_API_KEY", "OPENAI_API_KEY"];
const orig = Object.fromEntries(keys.map((k) => [k, mutableEnv[k]]));
const mockFetch = vi.fn<typeof fetch>();

function nimVector(): number[] {
  const vec = new Array<number>(env.EMBEDDING_ALT_DIM).fill(0);
  vec[0] = 1;
  return vec;
}

/** NIM stand-in: 422 whenever ANY input in the request contains the marker, else one vector per input. */
function nimEndpoint() {
  mockFetch.mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { input: string[] };
    if (body.input.some((text) => text.includes(BAD))) {
      return new Response('{"detail":"content safety"}', { status: 422 });
    }
    return new Response(
      JSON.stringify({ data: body.input.map((_t, index) => ({ index, embedding: nimVector() })) }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });
}

describe("TECH-06 F19: a rejected chunk does not fail the batch", () => {
  beforeEach(async () => {
    await resetDb();
    mockFetch.mockReset();
    mockEmbedContent.mockReset();
    resetProviderHealth();
    vi.stubGlobal("fetch", mockFetch);
    Object.assign(mutableEnv, { GEMINI_API_KEY: "gemini-test-key", OPENAI_API_KEY: "nvapi-test-key" });
    mockEmbedContent.mockImplementation(async ({ contents }: { contents: string[] }) => ({
      embeddings: contents.map(() => ({ values: new Array<number>(env.EMBEDDING_DIM).fill(0.01) })),
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    Object.assign(mutableEnv, orig);
    await resetDb();
    await prisma.$disconnect();
  });

  it("classifies 422 as a content rejection: not retried, no fallback, not an outage", () => {
    const err = new OpenAiHttpError(422, "content safety");
    expect(isContentRejectedError(err)).toBe(true);
    expect(isRetryableProviderError(err)).toBe(false);
    expect(isRetryableAsyncError(err)).toBe(false);
    expect(shouldFallback(err)).toBe(false);
    expect(isContentRejectedError(new OpenAiHttpError(503, "down"))).toBe(false);
    expect(isContentRejectedError(new OpenAiHttpError(429, "slow"))).toBe(false);
  });

  it("a batch with one rejected item: the others get vectors, the rejected one is null, no retry, no breaker", async () => {
    nimEndpoint();
    const texts = ["alpha chunk", `bad chunk ${BAD}`, "gamma chunk"];

    const vectors = await embedDocumentsWith("openai", texts);

    expect(vectors.map((v) => v !== null)).toEqual([true, false, true]);
    expect(vectors[0]).toHaveLength(env.EMBEDDING_ALT_DIM);
    // 1 batch call (422) + 3 single calls; the 422s were not retried.
    expect(mockFetch).toHaveBeenCalledTimes(4);
    expect(isDown("openai")).toBe(false);
  });

  it("embedDocuments keeps the Gemini column whole and nulls only the rejected alt entry", async () => {
    nimEndpoint();

    const result = await embedDocuments(["one", `two ${BAD}`, "three"]);

    expect(result.primary?.every((v) => v !== null)).toBe(true);
    expect(result.alt?.map((v) => v !== null)).toEqual([true, false, true]);
    expect(isDown("openai")).toBe(false);
    expect(isDown("gemini")).toBe(false);
  });

  it("a genuine NIM outage (503) is still an error, not a per-chunk null", async () => {
    mockFetch.mockImplementation(async () => new Response("down", { status: 503 }));
    await expect(embedDocumentsWith("openai", ["a", "b"])).rejects.toMatchObject({ status: 503 });
  });

  it("upload: a document with one rejected chunk is READY; only that chunk lacks the alt vector", async () => {
    nimEndpoint();
    const user = await signupUser("f19@example.com");
    const sections = ["alpha", "bravo", "charlie"].map(
      (w, i) => `# ${w}\n\n${`The ${w} clause applies ${i === 1 ? BAD : ""} to every employee. `.repeat(30)}`,
    );
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from(sections.join("\n\n"), "utf8"), "clauses.md");
    const versionId = up.body.latestVersion.id as string;

    await runIngestionPipeline(versionId);

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version.status).toBe("READY");
    const rows = await prisma.$queryRaw<
      Array<{ chunkIndex: number; hasPrimary: boolean; hasAlt: boolean; content: string }>
    >`SELECT "chunkIndex", ("embedding" IS NOT NULL) AS "hasPrimary", ("embeddingAlt" IS NOT NULL) AS "hasAlt", content
      FROM "Chunk" WHERE "versionId" = ${versionId}::uuid ORDER BY "chunkIndex"`;
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((r) => r.hasPrimary)).toBe(true);
    for (const row of rows) {
      expect(row.hasAlt).toBe(!row.content.includes(BAD));
    }
    expect(rows.some((r) => !r.hasAlt)).toBe(true);
    // The missing alt vector is a refusal, not an outage: no backfill job.
    expect(await prisma.job.count({ where: { type: "EMBED_BACKFILL" } })).toBe(0);
  });

  it("upload: Gemini down and the only alt chunk rejected -> still fails (nothing was embedded)", async () => {
    nimEndpoint();
    mockEmbedContent.mockRejectedValue(Object.assign(new Error("denied"), { status: 403 }));
    const user = await signupUser("f19b@example.com");
    const up = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from(`# Only\n\nA single chunk ${BAD} here.`, "utf8"), "one.md");
    const versionId = up.body.latestVersion.id as string;
    await prisma.documentVersion.update({ where: { id: versionId }, data: { attempts: 2 } });

    await runIngestionPipeline(versionId);

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version.status).toBe("FAILED");
    expect(version.errorCode).toBe("EMBEDDING_FAILED");
  });
});
