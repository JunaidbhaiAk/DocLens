import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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
import { embedDocumentsWith, embedQuery } from "../src/lib/embeddings.js";
import {
  extractWatchOuts,
  generateOverview,
  isDailyQuotaError,
  isRetryableProviderError,
  rewriteQuery,
  streamAnswer,
  summarizeVersionChanges,
  transcribePage,
  withProviderRetry,
} from "../src/lib/llm.js";
import { chatJson, chatStream, OpenAiHttpError } from "../src/lib/openaiCompat.js";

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

describe("TECH-02 — OpenAI-compatible NIM provider & routing", () => {
  const mutableEnv = env as unknown as {
    GEMINI_API_KEY: string;
    OPENAI_API_KEY: string;
    OPENAI_BASE_URL: string;
    LLM_PROVIDER_ANSWER: "gemini" | "openai";
    LLM_PROVIDER_FAST: "gemini" | "openai";
    LLM_PROVIDER_REWRITE: "gemini" | "openai";
    LLM_MODEL_ANSWER: string;
    LLM_MODEL_FAST: string;
    LLM_MODEL_REWRITE: string;
    LLM_MODEL_TRANSCRIBE: string;
    EMBEDDING_MODEL: string;
    EMBEDDING_DIM: number;
  };

  const orig = {
    GEMINI_API_KEY: env.GEMINI_API_KEY,
    OPENAI_API_KEY: env.OPENAI_API_KEY,
    OPENAI_BASE_URL: env.OPENAI_BASE_URL,
    LLM_PROVIDER_ANSWER: env.LLM_PROVIDER_ANSWER,
    LLM_PROVIDER_FAST: env.LLM_PROVIDER_FAST,
    LLM_PROVIDER_REWRITE: env.LLM_PROVIDER_REWRITE,
    LLM_MODEL_ANSWER: env.LLM_MODEL_ANSWER,
    LLM_MODEL_FAST: env.LLM_MODEL_FAST,
    LLM_MODEL_REWRITE: env.LLM_MODEL_REWRITE,
    LLM_MODEL_TRANSCRIBE: env.LLM_MODEL_TRANSCRIBE,
    EMBEDDING_MODEL: env.EMBEDDING_MODEL,
    EMBEDDING_DIM: env.EMBEDDING_DIM,
  };

  const mockFetch = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", mockFetch);
    mutableEnv.GEMINI_API_KEY = "gemini-test-key";
    mutableEnv.OPENAI_API_KEY = "nvapi-test-key";
    mutableEnv.OPENAI_BASE_URL = "https://integrate.api.nvidia.com/v1";
    mutableEnv.LLM_PROVIDER_ANSWER = "gemini";
    mutableEnv.LLM_PROVIDER_FAST = "gemini";
    mutableEnv.LLM_PROVIDER_REWRITE = "gemini";
    mutableEnv.LLM_MODEL_ANSWER = orig.LLM_MODEL_ANSWER;
    mutableEnv.LLM_MODEL_FAST = orig.LLM_MODEL_FAST;
    mutableEnv.LLM_MODEL_REWRITE = orig.LLM_MODEL_REWRITE;
    mutableEnv.LLM_MODEL_TRANSCRIBE = "gemini-3.1-flash-lite";
    mutableEnv.EMBEDDING_MODEL = "gemini-embedding-001";
    mutableEnv.EMBEDDING_DIM = 4;
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    Object.assign(mutableEnv, orig);
  });

  it("chatJson sends exact URL, auth, reasoning-off body, strips <think> & retries invalid Zod once", async () => {
    const schema = z.object({ answer: z.string(), count: z.number() });
    mockFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "<think>bad attempt</think>{not json}" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  reasoning_content: "secret reasoning field",
                  content: '<think>hidden chain of thought</think>\n{"answer":"ok","count":2}',
                },
              },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 5 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const res = await chatJson("z-ai/glm-5-3-flash", "System prompt", "User input", schema);
    expect(res.data).toEqual({ answer: "ok", count: 2 });
    expect(res.usages).toEqual([{ promptTokens: 12, completionTokens: 5 }]);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    const [url, init] = mockFetch.mock.calls[0]!;
    expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer nvapi-test-key");
    const parsedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(parsedBody.model).toBe("z-ai/glm-5-3-flash");
    expect(parsedBody.temperature).toBe(0.2);
    expect(parsedBody.response_format).toEqual({ type: "json_object" });
    expect(parsedBody.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(parsedBody.messages).toEqual([
      { role: "system", content: "System prompt" },
      { role: "user", content: "User input" },
    ]);
  });

  it("chatStream orders tokens, strips split <think> blocks & reasoning fields, stops on [DONE]", async () => {
    const sse = sseStreamFromChunks([
      'data: {"choices":[{"delta":{"reasoning_content":"secret1","content":"<thi"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning":"secret2","content":"nk>internal</th"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"ink>Hello "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"world"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":3}}\n\n',
      "data: [DONE]\n\n",
      'data: {"choices":[{"delta":{"content":" should-not-appear"}}]}\n\n',
    ]);

    mockFetch.mockResolvedValueOnce(
      new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    );

    const tokens: string[] = [];
    const result = await chatStream(
      "nvidia/nemotron-3-super-120b-a12b",
      "Answer strictly.",
      [{ role: "USER", content: "Earlier" }],
      "Latest question",
      (t) => tokens.push(t),
    );

    expect(tokens.join("")).toBe("Hello world");
    expect(result.text).toBe("Hello world");
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 3 });

    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body.stream).toBe(true);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  it("chatStream honors AbortSignal and streamAnswer does not retry mid-stream errors after tokens", async () => {
    const abortCtrl = new AbortController();
    const sseAbort = sseStreamFromChunks([
      'data: {"choices":[{"delta":{"content":"Part1"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Part2"}}]}\n\n',
    ]);
    mockFetch.mockResolvedValueOnce(new Response(sseAbort, { status: 200 }));

    const abortTokens: string[] = [];
    await chatStream(
      "z-ai/glm-5-3-flash",
      "Sys",
      [],
      "Q",
      (t) => {
        abortTokens.push(t);
        abortCtrl.abort();
      },
      abortCtrl.signal,
    );
    expect(abortTokens).toEqual(["Part1"]);

    mutableEnv.LLM_PROVIDER_ANSWER = "openai";
    mutableEnv.LLM_MODEL_ANSWER = "z-ai/glm-5-3-flash";
    const brokenAfterToken = sseStreamFromChunks(
      ['data: {"choices":[{"delta":{"content":"First"}}]}\n\n'],
      new TypeError("terminated mid-stream"),
    );
    mockFetch.mockResolvedValueOnce(new Response(brokenAfterToken, { status: 200 }));

    const emitted: string[] = [];
    await expect(
      streamAnswer({
        sourcesBlock: "[1] doc",
        history: [],
        question: "What?",
        onToken: (t) => emitted.push(t),
      }),
    ).rejects.toThrow("terminated mid-stream");

    expect(emitted).toEqual(["First"]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("with all providers = openai, transcribePage and embeddings still use Gemini with dedicated models", async () => {
    mutableEnv.LLM_PROVIDER_ANSWER = "openai";
    mutableEnv.LLM_PROVIDER_FAST = "openai";
    mutableEnv.LLM_PROVIDER_REWRITE = "openai";
    mutableEnv.LLM_MODEL_ANSWER = "z-ai/glm-5-3-flash";
    mutableEnv.LLM_MODEL_FAST = "z-ai/glm-5-3-flash";
    mutableEnv.LLM_MODEL_REWRITE = "nvidia/llama-3.1-nemotron-nano-8b-v1";
    mutableEnv.LLM_MODEL_TRANSCRIBE = "gemini-3.1-flash-lite";

    mockGenerateContent.mockResolvedValueOnce({
      text: "Transcribed page text",
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
    });
    const page = await transcribePage({
      pdfBase64: "ZmFrZS1wZGY=",
      renderPng: async () => "UE5H",
    });
    expect(page).toEqual({ text: "Transcribed page text", provider: "gemini" });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-3.1-flash-lite" }),
    );

    mockEmbedContent
      .mockResolvedValueOnce({ embeddings: [{ values: [3, 4, 0, 0] }] })
      .mockResolvedValueOnce({ embeddings: [{ values: [0, 0, 3, 4] }] });
    const docVecs = await embedDocumentsWith("gemini", ["chunk 1"]);
    const qVec = await embedQuery("question");
    expect(docVecs[0]?.[0]).toBeCloseTo(0.6);
    expect(qVec?.column).toBe("embedding");
    expect(qVec?.vector[3]).toBeCloseTo(0.8);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockEmbedContent).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-embedding-001" }),
    );

    // Text operations route through OpenAI-compatible fetch with rewrite fallback on error
    mockFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: "Summary.",
                    keyTopics: ["Leave"],
                    suggestedQuestions: ["Q1?", "Q2?", "Q3?", "Q4?", "Q5?"],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: '{"items":[]}' } }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"items":[{"id":"c1","title":"Leave updated"}]}' } }],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "bad request" }), { status: 400 }),
      );

    const overview = await generateOverview({ title: "Doc", headings: [], excerpt: "Body" });
    expect(overview?.summary).toBe("Summary.");
    const watchOuts = await extractWatchOuts({ title: "Doc", body: "Clause 1" });
    expect(watchOuts).toEqual([]);
    const changes = await summarizeVersionChanges([
      {
        id: "c1",
        kind: "NUMBERS",
        fallbackTitle: "Updated",
        sectionPath: null,
        oldQuote: "15 days",
        newQuote: "20 days",
        numberLabel: "15 -> 20",
        numberOld: "15",
        numberNew: "20",
      },
    ]);
    expect(changes).toEqual([{ id: "c1", title: "Leave updated" }]);

    // Rewrite falls back to original question on provider failure
    const rewritten = await rewriteQuery([{ role: "USER", content: "Hi" }], "What is sick leave?");
    expect(rewritten).toBe("What is sick leave?");
    expect(mockFetch).toHaveBeenCalled();
  });

  it("Quota guard: daily-quota 429 is not retried; short 429 IS retried with backoff", async () => {
    const dailyErr = new OpenAiHttpError(429, "Rate limit exceeded", "120");
    expect(isDailyQuotaError(dailyErr)).toBe(true);
    expect(isRetryableProviderError(dailyErr)).toBe(false);

    const dailyAttempt = vi.fn().mockRejectedValue(dailyErr);
    await expect(withProviderRetry(dailyAttempt)).rejects.toThrow("OpenAI-compatible API error");
    expect(dailyAttempt).toHaveBeenCalledTimes(1);

    const shortErr = new OpenAiHttpError(429, "Too many requests per minute", "5");
    expect(isDailyQuotaError(shortErr)).toBe(false);
    expect(isRetryableProviderError(shortErr)).toBe(true);

    const shortAttempt = vi.fn().mockRejectedValueOnce(shortErr).mockResolvedValueOnce("recovered");
    await expect(withProviderRetry(shortAttempt)).resolves.toBe("recovered");
    expect(shortAttempt).toHaveBeenCalledTimes(2);
  });
});
