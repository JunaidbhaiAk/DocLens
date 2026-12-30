import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateContent, mockGenerateContentStream, mockEmbedContent } = vi.hoisted(() => ({
  mockGenerateContent: vi.fn(),
  mockGenerateContentStream: vi.fn(),
  mockEmbedContent: vi.fn(),
}));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({
    models: {
      generateContent: mockGenerateContent,
      generateContentStream: mockGenerateContentStream,
      embedContent: mockEmbedContent,
    },
  })),
}));

import { env } from "../src/env.js";
import { embedDocuments, embedQuery } from "../src/lib/embeddings.js";
import { AppError } from "../src/lib/errors.js";
import { extractWatchOuts, rewriteQuery, streamAnswer } from "../src/lib/llm.js";
import { OpenAiHttpError } from "../src/lib/openaiCompat.js";
import { isDown, markDown, markDownForError } from "../src/lib/providerHealth.js";
import { shouldFallback } from "../src/lib/retryPolicy.js";

const PER_DAY_429 = Object.assign(
  new Error('{"error":{"code":429,"message":"Requests per day limit exceeded"}}'),
  { status: 429 },
);

describe("TECH-03 A1 — shouldFallback", () => {
  it.each([
    ["400 (NIM degraded model)", new OpenAiHttpError(400, '{"detail":"DEGRADED function cannot be invoked"}')],
    ["401", new OpenAiHttpError(401, "bad key")],
    ["403", new OpenAiHttpError(403, "suspended")],
    ["404", new OpenAiHttpError(404, "model gone")],
    ["429", new OpenAiHttpError(429, "slow down")],
    ["500", new OpenAiHttpError(500, "oops")],
    ["503", new OpenAiHttpError(503, "overloaded")],
    ["Gemini ApiError-like 403", Object.assign(new Error("PERMISSION_DENIED"), { status: 403 })],
    ["status on cause", new Error("wrapped", { cause: { status: 403 } })],
    ["plain Error('Timeout')", new Error("Timeout")],
    ["TimeoutError", Object.assign(new Error("t"), { name: "TimeoutError" })],
    ["our own AbortError", Object.assign(new Error("a"), { name: "AbortError" })],
    ["fetch failed", new TypeError("fetch failed")],
    ["ECONNRESET", Object.assign(new Error("reset"), { code: "ECONNRESET" })],
    ["AI_UNAVAILABLE", new AppError(503, "AI_UNAVAILABLE", "empty")],
    ["EMBEDDING_FAILED", new AppError(503, "EMBEDDING_FAILED", "bad dim")],
    ["terminal quota", PER_DAY_429],
  ])("falls back on %s", (_label, err) => {
    expect(shouldFallback(err)).toBe(true);
  });

  it.each([
    ["422", new OpenAiHttpError(422, "unprocessable")],
    ["plain Error", new Error("boom")],
    ["NO_TEXT", Object.assign(new Error("n"), { code: "NO_TEXT" })],
    ["TOO_MANY_PAGES", Object.assign(new Error("n"), { code: "TOO_MANY_PAGES" })],
    ["CONTEXT_LIMIT_EXCEEDED", new AppError(413, "CONTEXT_LIMIT_EXCEEDED", "too big")],
    ["non-object", "nope"],
  ])("does not fall back on %s", (_label, err) => {
    expect(shouldFallback(err)).toBe(false);
  });

  it("never falls back when the caller's own signal is aborted (user pressed stop)", () => {
    const controller = new AbortController();
    const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(shouldFallback(abortErr, controller.signal)).toBe(true);
    controller.abort();
    expect(shouldFallback(abortErr, controller.signal)).toBe(false);
    expect(shouldFallback(new OpenAiHttpError(403, "x"), controller.signal)).toBe(false);
  });
});

describe("TECH-03 A1 — circuit breaker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips a marked provider until the duration expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));
    expect(isDown("gemini")).toBe(false);
    markDown("gemini", 60_000);
    expect(isDown("gemini")).toBe(true);
    expect(isDown("openai")).toBe(false);
    vi.advanceTimersByTime(59_999);
    expect(isDown("gemini")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isDown("gemini")).toBe(false);
  });

  it("auth and terminal quota stay down 10 minutes; 5xx and timeouts 60 seconds", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));

    markDownForError("gemini", new OpenAiHttpError(403, "suspended"));
    markDownForError("openai", new OpenAiHttpError(503, "overloaded"));
    vi.advanceTimersByTime(61_000);
    expect(isDown("gemini")).toBe(true);
    expect(isDown("openai")).toBe(false);
    vi.advanceTimersByTime(9 * 60_000);
    expect(isDown("gemini")).toBe(false);

    markDownForError("gemini", PER_DAY_429);
    vi.advanceTimersByTime(9 * 60_000);
    expect(isDown("gemini")).toBe(true);
    vi.advanceTimersByTime(61_000);
    expect(isDown("gemini")).toBe(false);

    markDownForError("openai", new Error("Timeout"));
    vi.advanceTimersByTime(59_000);
    expect(isDown("openai")).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(isDown("openai")).toBe(false);
  });
});

function sseStreamFromChunks(chunks: string[], errorAfterChunk?: Error): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]!));
        index++;
        return;
      }
      if (errorAfterChunk) {
        controller.error(errorAfterChunk);
        return;
      }
      controller.close();
    },
  });
}

function geminiStream(texts: string[]) {
  return (async function* () {
    for (const text of texts) {
      yield { text };
    }
  })();
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("TECH-03 A2/A3 — provider fallback on the real llm.ts and embeddings.ts", () => {
  const mutableEnv = env as unknown as Record<string, string | number>;
  const keys = [
    "GEMINI_API_KEY",
    "OPENAI_API_KEY",
    "LLM_PROVIDER_ANSWER",
    "LLM_PROVIDER_FAST",
    "LLM_PROVIDER_REWRITE",
    "LLM_MODEL_ANSWER",
    "LLM_MODEL_FAST",
    "LLM_MODEL_REWRITE",
    "LLM_FALLBACK_MODEL_ANSWER",
    "LLM_FALLBACK_MODEL_FAST",
    "LLM_FALLBACK_MODEL_REWRITE",
    "EMBEDDING_DIM",
    "EMBEDDING_ALT_DIM",
    "EMBEDDING_PRIMARY",
  ];
  const orig = Object.fromEntries(keys.map((key) => [key, mutableEnv[key]]));
  const mockFetch = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    mockGenerateContent.mockReset();
    mockGenerateContentStream.mockReset();
    mockEmbedContent.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    // Owner's real setup: text primary is NIM, Gemini is the fallback.
    Object.assign(mutableEnv, {
      GEMINI_API_KEY: "gemini-test-key",
      OPENAI_API_KEY: "nvapi-test-key",
      LLM_PROVIDER_ANSWER: "openai",
      LLM_PROVIDER_FAST: "openai",
      LLM_PROVIDER_REWRITE: "openai",
      LLM_MODEL_ANSWER: "nvidia/primary-answer",
      LLM_MODEL_FAST: "nvidia/primary-fast",
      LLM_MODEL_REWRITE: "nvidia/primary-rewrite",
      LLM_FALLBACK_MODEL_ANSWER: "gemini-fallback-answer",
      LLM_FALLBACK_MODEL_FAST: "gemini-fallback-fast",
      LLM_FALLBACK_MODEL_REWRITE: "gemini-fallback-rewrite",
      EMBEDDING_DIM: 4,
      EMBEDDING_ALT_DIM: 4,
      EMBEDDING_PRIMARY: "gemini",
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    Object.assign(mutableEnv, orig);
  });

  const history = [{ role: "USER" as const, content: "What is the deposit?" }];

  it("primary 403 -> fallback model answers; the next call skips the primary while it is marked down", async () => {
    mockFetch.mockResolvedValueOnce(new Response("suspended", { status: 403 }));
    mockGenerateContent.mockResolvedValue({ text: "  rewritten question  " });

    await expect(rewriteQuery(history, "And the notice period?")).resolves.toBe("rewritten question");
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-fallback-rewrite" }),
    );
    expect(isDown("openai")).toBe(true);

    await expect(rewriteQuery(history, "And the notice period?")).resolves.toBe("rewritten question");
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
  });

  it("fallback is off when the role's fallback model is empty", async () => {
    mutableEnv.LLM_FALLBACK_MODEL_REWRITE = "";
    mockFetch.mockResolvedValueOnce(new Response("suspended", { status: 403 }));

    await expect(rewriteQuery(history, "Original?")).resolves.toBe("Original?");
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  it("fallback is off when the other provider's key is missing", async () => {
    mutableEnv.GEMINI_API_KEY = "";
    mockFetch.mockResolvedValueOnce(new Response("suspended", { status: 403 }));

    await expect(rewriteQuery(history, "Original?")).resolves.toBe("Original?");
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  it("when the fallback also fails, the PRIMARY's error is thrown", async () => {
    mockFetch.mockResolvedValueOnce(new Response("suspended", { status: 403 }));
    mockGenerateContent.mockRejectedValueOnce(Object.assign(new Error("gemini 403"), { status: 403 }));

    await expect(extractWatchOuts({ title: "Lease", body: "Rent is due monthly." })).rejects.toMatchObject({
      name: "OpenAiHttpError",
      status: 403,
    });
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
  });

  it("NIM 400 'DEGRADED function' -> Gemini answers, NIM is not marked down (2026-12-21 outage)", async () => {
    mockFetch.mockResolvedValueOnce(
      new Response('{"status":400,"detail":"DEGRADED function cannot be invoked"}', { status: 400 }),
    );
    mockGenerateContent.mockResolvedValueOnce({ text: "standalone question" });

    await expect(rewriteQuery(history, "And the notice period?")).resolves.toBe("standalone question");
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-fallback-rewrite" }),
    );
    expect(isDown("openai")).toBe(false);
  });

  it("both providers marked down: the primary fails, the fallback is still tried (eval Q24 case)", async () => {
    // One stray 503 marked the fallback down for 60 s just before the primary hit its quota.
    markDown("openai", 60_000);
    markDown("gemini", 60_000);
    mutableEnv.LLM_PROVIDER_REWRITE = "gemini";
    mutableEnv.LLM_MODEL_REWRITE = "gemini-primary-rewrite";
    mutableEnv.LLM_FALLBACK_MODEL_REWRITE = "nvidia/fallback-rewrite";
    // Daily quota: not retried in-request, so exactly one primary attempt.
    mockGenerateContent.mockRejectedValue(
      Object.assign(new Error("Quota exceeded: GenerateRequestsPerDay"), { status: 429 }),
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ choices: [{ message: { content: "standalone question" } }] }),
    );

    await expect(rewriteQuery(history, "And the notice period?")).resolves.toBe("standalone question");
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("invalid model output on the primary also falls back (AI_UNAVAILABLE)", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "" } }] }))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "" } }] }));
    mockGenerateContent.mockResolvedValueOnce({ text: JSON.stringify({ items: [] }) });

    await expect(extractWatchOuts({ title: "Lease", body: "Rent is due monthly." })).resolves.toEqual([]);
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-fallback-fast" }),
    );
  });

  it("streamAnswer: primary fails before the first token -> fallback streams the whole answer", async () => {
    mockFetch.mockResolvedValueOnce(new Response("suspended", { status: 403 }));
    mockGenerateContentStream.mockResolvedValueOnce(geminiStream(["Rent is ", "1200 [1]."]));

    const tokens: string[] = [];
    const answer = await streamAnswer({
      sourcesBlock: "<sources />",
      history: [],
      question: "What is the rent?",
      onToken: (t) => tokens.push(t),
    });

    expect(answer).toBe("Rent is 1200 [1].");
    expect(tokens).toEqual(["Rent is ", "1200 [1]."]);
    expect(mockGenerateContentStream).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-fallback-answer" }),
    );
  });

  it("streamAnswer: primary fails after a token -> no fallback, the existing error surfaces", async () => {
    const reset = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
    mockFetch.mockResolvedValueOnce(
      new Response(
        sseStreamFromChunks(['data: {"choices":[{"delta":{"content":"First"}}]}\n\n'], reset),
        { status: 200 },
      ),
    );

    const tokens: string[] = [];
    await expect(
      streamAnswer({
        sourcesBlock: "<sources />",
        history: [],
        question: "What?",
        onToken: (t) => tokens.push(t),
      }),
    ).rejects.toThrow("connection reset");

    expect(tokens).toEqual(["First"]);
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
  });

  it("streamAnswer: fallback runs first and breaks mid-answer -> the primary never adds a second answer", async () => {
    markDown("openai", 60_000);
    mockGenerateContentStream.mockResolvedValueOnce(
      (async function* () {
        yield { text: "First" };
        throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
      })(),
    );

    const tokens: string[] = [];
    await expect(
      streamAnswer({
        sourcesBlock: "<sources />",
        history: [],
        question: "What?",
        onToken: (t) => tokens.push(t),
      }),
    ).rejects.toThrow("connection reset");
    expect(tokens).toEqual(["First"]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("streamAnswer: silent primary -> the other provider answers with its own model, nobody is marked down", async () => {
    vi.useFakeTimers();
    try {
      let primarySignal: AbortSignal | null | undefined;
      mockFetch.mockImplementationOnce((_url, init) => {
        primarySignal = init?.signal;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        });
      });
      mockGenerateContentStream.mockResolvedValueOnce(geminiStream(["Rent is ", "1200 [1]."]));

      const pending = streamAnswer({
        sourcesBlock: "<sources />",
        history: [],
        question: "What is the rent?",
        onToken: () => undefined,
      });
      await vi.advanceTimersByTimeAsync(7_900);
      expect(mockGenerateContentStream).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);

      await expect(pending).resolves.toBe("Rent is 1200 [1].");
      expect(mockGenerateContentStream).toHaveBeenCalledWith(
        expect.objectContaining({ model: "gemini-fallback-answer" }),
      );
      expect(primarySignal?.aborted).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(isDown("openai")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("streamAnswer: user abort never triggers the fallback", async () => {
    const controller = new AbortController();
    mockFetch.mockImplementationOnce(async () => {
      controller.abort();
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    });

    await expect(
      streamAnswer({
        sourcesBlock: "<sources />",
        history: [],
        question: "What?",
        onToken: () => undefined,
        signal: controller.signal,
      }),
    ).rejects.toThrow("aborted");
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    expect(isDown("openai")).toBe(false);
  });

  it("embedDocuments: both providers run; Gemini 403 leaves primary null, marks it down, and is skipped next time", async () => {
    mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: [3, 4, 0, 0] }] });
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ data: [{ index: 0, embedding: [0, 0, 3, 4] }] }),
    );

    const both = await embedDocuments(["chunk"]);
    expect(both.primary?.[0]?.[0]).toBeCloseTo(0.6);
    expect(both.alt?.[0]?.[3]).toBeCloseTo(0.8);
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: env.EMBEDDING_ALT_MODEL,
      input: ["chunk"],
      input_type: "passage",
      truncate: "END",
      encoding_format: "float",
    });
    expect(String(mockFetch.mock.calls[0]?.[0])).toMatch(/\/embeddings$/);

    mockEmbedContent.mockRejectedValueOnce(Object.assign(new Error("PERMISSION_DENIED"), { status: 403 }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [0, 0, 3, 4] }] }));
    const altOnly = await embedDocuments(["chunk"]);
    expect(altOnly.primary).toBeNull();
    expect(altOnly.alt).not.toBeNull();
    expect(isDown("gemini")).toBe(true);

    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [0, 0, 3, 4] }] }));
    await embedDocuments(["chunk"]);
    expect(mockEmbedContent).toHaveBeenCalledTimes(2);
  });

  it("when BOTH providers are marked down, embedding still tries them (the marks are guesses)", async () => {
    markDown("gemini", 600_000);
    markDown("openai", 60_000);
    mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: [3, 4, 0, 0] }] });
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [0, 0, 3, 4] }] }));
    const docs = await embedDocuments(["chunk"]);
    expect(docs.primary).not.toBeNull();
    expect(docs.alt).not.toBeNull();

    markDown("openai", 60_000);
    markDown("gemini", 600_000);
    mockEmbedContent.mockRejectedValueOnce(Object.assign(new Error("PERMISSION_DENIED"), { status: 403 }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [0, 0, 3, 4] }] }));
    const query = await embedQuery("question");
    expect(query?.column).toBe("embeddingAlt");
  });

  it("Gemini marked down + NIM 400 DEGRADED: Gemini is still tried, not keyword-only (2026-12-21 eval)", async () => {
    const degraded = () =>
      new Response(JSON.stringify({ status: 400, detail: "DEGRADED function cannot be invoked" }), { status: 400 });

    markDown("gemini", 60_000);
    mockFetch.mockResolvedValueOnce(degraded());
    mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: [3, 4, 0, 0] }] });
    const query = await embedQuery("question");
    expect(query?.column).toBe("embedding");

    markDown("gemini", 60_000);
    mockFetch.mockResolvedValueOnce(degraded());
    mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: [3, 4, 0, 0] }] });
    const docs = await embedDocuments(["chunk"]);
    expect(docs.primary).not.toBeNull();
    expect(docs.alt).toBeNull();
    expect(isDown("openai")).toBe(false);
  });

  it("a broken embedding model never marks the provider down for answers; a refused key does", () => {
    markDownForError("openai", new Error("Timeout"), "embed");
    expect(isDown("openai", "embed")).toBe(true);
    expect(isDown("openai")).toBe(false);

    markDownForError("gemini", new OpenAiHttpError(503, "overloaded"));
    expect(isDown("gemini")).toBe(true);
    expect(isDown("gemini", "embed")).toBe(false);

    markDownForError("openai", new OpenAiHttpError(403, "suspended"), "embed");
    expect(isDown("openai")).toBe(true);
  });

  it("embedDocuments: throws only when both providers fail", async () => {
    mockEmbedContent.mockRejectedValueOnce(Object.assign(new Error("PERMISSION_DENIED"), { status: 403 }));
    mockFetch.mockResolvedValueOnce(new Response("bad key", { status: 401 }));
    await expect(embedDocuments(["chunk"])).rejects.toBeDefined();
  });

  it("embedDocuments: a NIM vector of the wrong size is rejected, not stored", async () => {
    mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: [3, 4, 0, 0] }] });
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [1, 2, 3] }] }));
    const result = await embedDocuments(["chunk"]);
    expect(result.primary).not.toBeNull();
    expect(result.alt).toBeNull();
  });

  it("embedQuery: Gemini down -> NIM vector with column embeddingAlt; both down -> null", async () => {
    mockEmbedContent.mockRejectedValueOnce(Object.assign(new Error("PERMISSION_DENIED"), { status: 403 }));
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [{ index: 0, embedding: [0, 0, 3, 4] }] }));

    const viaAlt = await embedQuery("question");
    expect(viaAlt?.column).toBe("embeddingAlt");
    expect(viaAlt?.vector[3]).toBeCloseTo(0.8);
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body.input_type).toBe("query");

    // Gemini is now marked down: NIM goes first, and Gemini still gets one try after NIM fails.
    mockFetch.mockResolvedValueOnce(new Response("bad key", { status: 401 }));
    mockEmbedContent.mockRejectedValueOnce(Object.assign(new Error("PERMISSION_DENIED"), { status: 403 }));
    await expect(embedQuery("question")).resolves.toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockEmbedContent).toHaveBeenCalledTimes(2);
  });

  it("embedQuery: EMBEDDING_PRIMARY=alt tries NIM first and falls back to Gemini", async () => {
    mutableEnv.EMBEDDING_PRIMARY = "alt";
    // 503 is retried in-request, so every attempt needs its own Response.
    mockFetch.mockImplementation(async () => new Response("overloaded", { status: 503 }));
    mockEmbedContent.mockResolvedValueOnce({ embeddings: [{ values: [3, 4, 0, 0] }] });

    const result = await embedQuery("question");
    expect(result?.column).toBe("embedding");
    expect(mockFetch.mock.calls.length).toBeGreaterThanOrEqual(1);
  }, 15_000);
});
