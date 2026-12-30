import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGenerateContent, mockEmbedContent } = vi.hoisted(() => ({
  mockGenerateContent: vi.fn(),
  mockEmbedContent: vi.fn(),
}));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({
    models: { generateContent: mockGenerateContent, embedContent: mockEmbedContent },
  })),
}));

import { env } from "../src/env.js";
import { embedQuery } from "../src/lib/embeddings.js";
import { rerankChunks } from "../src/lib/llm.js";
import { isDown } from "../src/lib/providerHealth.js";

const mutableEnv = env as unknown as Record<string, unknown>;
const original = { ...mutableEnv };
const mockFetch = vi.fn<typeof fetch>();
const input = { question: "How long is the notice?", sourcesBlock: "<sources></sources>" };

function answer(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
}

/** A provider that never answers, but stops when its request is cancelled. */
function hang(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    const stop = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
  });
}

beforeEach(() => {
  mockFetch.mockReset();
  mockGenerateContent.mockReset();
  mockEmbedContent.mockReset();
  vi.stubGlobal("fetch", mockFetch);
  Object.assign(mutableEnv, {
    GEMINI_API_KEY: "gemini-test-key",
    OPENAI_API_KEY: "nvapi-test-key",
    LLM_PROVIDER_FAST: "openai",
    LLM_MODEL_FAST: "nvidia/primary-fast",
    LLM_FALLBACK_MODEL_FAST: "gemini-fallback-fast",
    RERANK_TIMEOUT_MS: 200,
    EMBEDDING_DIM: 4,
    EMBEDDING_ALT_DIM: 4,
    EMBEDDING_PRIMARY: "gemini",
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
  Object.assign(mutableEnv, original);
});

describe("rerankChunks", () => {
  it("returns the order the model gives", async () => {
    mockFetch.mockResolvedValueOnce(answer('{"order":[3,1,2]}'));
    await expect(rerankChunks(input)).resolves.toEqual([3, 1, 2]);
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  it("asks the other provider when the first one fails", async () => {
    mockFetch.mockResolvedValueOnce(new Response("no", { status: 400 }));
    mockGenerateContent.mockResolvedValueOnce({ text: '{"order":[2]}' });
    await expect(rerankChunks(input)).resolves.toEqual([2]);
  });

  it("gives up within its time limit, asks nobody else and marks nobody down", async () => {
    mockFetch.mockImplementation((_url, init) => hang(init?.signal));
    const startedAt = Date.now();
    await expect(rerankChunks(input)).resolves.toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(1_500);
    expect(mockGenerateContent).not.toHaveBeenCalled();
    expect(isDown("openai")).toBe(false);
  });

  it.each(["not json", '{"order":"3,1"}', '{"order":[1.5]}', '{"order":[0]}'])(
    "returns null for unusable output from both providers: %s",
    async (text) => {
      mockFetch.mockImplementation(async () => answer(text));
      mockGenerateContent.mockResolvedValue({ text });
      await expect(rerankChunks(input)).resolves.toBeNull();
    },
  );

  it("returns null when the user has already stopped", async () => {
    mockFetch.mockImplementation((_url, init) => hang(init?.signal));
    await expect(rerankChunks({ ...input, signal: AbortSignal.abort() })).resolves.toBeNull();
  });
});

describe("embedQuery while someone waits for the answer", () => {
  it("asks a failing provider once and moves on to the other", async () => {
    mockEmbedContent.mockRejectedValue(Object.assign(new Error("overloaded"), { status: 503 }));
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ index: 0, embedding: [0, 0, 3, 4] }] }), { status: 200 }),
    );
    expect((await embedQuery("question"))?.column).toBe("embeddingAlt");
    expect(mockEmbedContent).toHaveBeenCalledTimes(1);
  });

  it("still retries when there is no other provider", async () => {
    mutableEnv.OPENAI_API_KEY = "";
    mockEmbedContent
      .mockRejectedValueOnce(Object.assign(new Error("overloaded"), { status: 503 }))
      .mockResolvedValueOnce({ embeddings: [{ values: [3, 4, 0, 0] }] });
    expect((await embedQuery("question"))?.column).toBe("embedding");
    expect(mockEmbedContent).toHaveBeenCalledTimes(2);
  });
});
