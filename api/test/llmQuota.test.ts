import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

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

import request from "supertest";
import { app } from "../src/app.js";
import { PROMPTS } from "../src/chat/prompts.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import {
  buildModelConfig,
  generateOverview,
  isDailyQuotaError,
  isRetryableProviderError,
  rewriteQuery,
  streamAnswer,
  withProviderRetry,
} from "../src/lib/llm.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

describe("Part B & C — Gemma compatibility + Daily Quota 429 Guard", () => {
  const mutableEnv = env as unknown as {
    GEMINI_API_KEY: string;
    LLM_PROVIDER_ANSWER: "gemini" | "openai";
    LLM_PROVIDER_FAST: "gemini" | "openai";
    LLM_PROVIDER_REWRITE: "gemini" | "openai";
    LLM_MODEL_REWRITE: string;
    LLM_MODEL_FAST: string;
    LLM_MODEL_ANSWER: string;
  };
  const origKey = env.GEMINI_API_KEY;
  const origProvAnswer = env.LLM_PROVIDER_ANSWER;
  const origProvFast = env.LLM_PROVIDER_FAST;
  const origProvRewrite = env.LLM_PROVIDER_REWRITE;
  const origRewrite = env.LLM_MODEL_REWRITE;
  const origFast = env.LLM_MODEL_FAST;
  const origAnswer = env.LLM_MODEL_ANSWER;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mutableEnv.GEMINI_API_KEY = "test-key";
    mutableEnv.LLM_PROVIDER_ANSWER = "gemini";
    mutableEnv.LLM_PROVIDER_FAST = "gemini";
    mutableEnv.LLM_PROVIDER_REWRITE = "gemini";
    mutableEnv.LLM_MODEL_REWRITE = origRewrite;
    mutableEnv.LLM_MODEL_FAST = origFast;
    mutableEnv.LLM_MODEL_ANSWER = origAnswer;
  });

  afterAll(async () => {
    mutableEnv.GEMINI_API_KEY = origKey;
    mutableEnv.LLM_PROVIDER_ANSWER = origProvAnswer;
    mutableEnv.LLM_PROVIDER_FAST = origProvFast;
    mutableEnv.LLM_PROVIDER_REWRITE = origProvRewrite;
    mutableEnv.LLM_MODEL_REWRITE = origRewrite;
    mutableEnv.LLM_MODEL_FAST = origFast;
    mutableEnv.LLM_MODEL_ANSWER = origAnswer;
    await resetDb();
    await prisma.$disconnect();
  });

  it("buildModelConfig & rewriteQuery: gemma-* omits unsupported config and prepends instruction; gemini-* sends them unchanged", async () => {
    const gemmaBuilt = buildModelConfig("gemma-4-31b-it", {
      systemInstruction: PROMPTS.rewriteQuery,
      responseMimeType: "application/json",
      thinkingBudget: 0,
    });
    expect(gemmaBuilt.isGemma).toBe(true);
    expect(gemmaBuilt.config.systemInstruction).toBeUndefined();
    expect(gemmaBuilt.config.responseMimeType).toBeUndefined();
    expect(gemmaBuilt.config.thinkingConfig).toBeUndefined();

    const geminiBuilt = buildModelConfig("gemini-3.1-flash-lite", {
      systemInstruction: PROMPTS.rewriteQuery,
      responseMimeType: "application/json",
      thinkingBudget: 0,
    });
    expect(geminiBuilt.isGemma).toBe(false);
    expect(geminiBuilt.config.systemInstruction).toBe(PROMPTS.rewriteQuery);
    expect(geminiBuilt.config.responseMimeType).toBe("application/json");
    expect(geminiBuilt.config.thinkingConfig).toEqual({ thinkingBudget: 0 });

    // Gemma rewrite call strips quotes & code fences cleanly
    mutableEnv.LLM_MODEL_REWRITE = "gemma-4-31b-it";
    mockGenerateContent.mockResolvedValueOnce({
      text: '```text\n"How many days of sick leave?"\n```',
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8 },
    });

    const gemmaRewritten = await rewriteQuery(
      [{ role: "USER", content: "What about leave?" }],
      "And sick days?",
    );
    expect(gemmaRewritten).toBe("How many days of sick leave?");
    const gemmaReq = mockGenerateContent.mock.calls[0]?.[0] as {
      model: string;
      contents: string;
      config: Record<string, unknown>;
    };
    expect(gemmaReq.model).toBe("gemma-4-31b-it");
    expect(gemmaReq.contents.startsWith(PROMPTS.rewriteQuery)).toBe(true);
    expect(gemmaReq.config.systemInstruction).toBeUndefined();
    expect(gemmaReq.config.responseMimeType).toBeUndefined();
    expect(gemmaReq.config.thinkingConfig).toBeUndefined();

    // Gemini rewrite + overview send systemInstruction / responseMimeType / thinkingConfig unchanged
    mutableEnv.LLM_MODEL_REWRITE = "gemini-3.5-flash";
    mockGenerateContent.mockResolvedValueOnce({
      text: "What are the sick leave rules?",
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 7 },
    });
    const geminiRewritten = await rewriteQuery(
      [{ role: "USER", content: "What about leave?" }],
      "And sick days?",
    );
    expect(geminiRewritten).toBe("What are the sick leave rules?");
    const geminiReq = mockGenerateContent.mock.calls[1]?.[0] as {
      config: Record<string, unknown>;
    };
    expect(geminiReq.config.systemInstruction).toBe(PROMPTS.rewriteQuery);
    expect(geminiReq.config.thinkingConfig).toEqual({ thinkingBudget: 0 });

    mutableEnv.LLM_MODEL_FAST = "gemini-3.1-flash-lite";
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        summary: "Short summary.",
        keyTopics: ["Leave"],
        suggestedQuestions: ["Q1?", "Q2?", "Q3?", "Q4?", "Q5?"],
      }),
    });
    const overview = await generateOverview({ title: "Policy", headings: [], excerpt: "Annual leave is 15 days." });
    expect(overview?.summary).toBe("Short summary.");
    const ovReq = mockGenerateContent.mock.calls[2]?.[0] as { config: Record<string, unknown> };
    expect(ovReq.config.responseMimeType).toBe("application/json");
    expect(ovReq.config.thinkingConfig).toEqual({ thinkingBudget: 0 });

    // Rewrite error returns original question safely
    mockGenerateContent.mockRejectedValueOnce(new Error("503 upstream"));
    const fallback = await rewriteQuery(
      [{ role: "USER", content: "What about leave?" }],
      "Original follow-up?",
    );
    expect(fallback).toBe("Original follow-up?");
  });

  it("429 quota guard: daily-quota 429 fails immediately without retry; short 429 retries; ingestion sets AI_QUOTA_EXCEEDED", async () => {
    const dailyQuotaErr = Object.assign(
      new Error(
        '{"error":{"code":429,"message":"Requests per day limit exceeded","details":[{"retryDelay":"4100s"}]}}',
      ),
      { status: 429 },
    );
    expect(isDailyQuotaError(dailyQuotaErr)).toBe(true);
    expect(isRetryableProviderError(dailyQuotaErr)).toBe(false);

    const perDayFn = vi.fn().mockRejectedValue(dailyQuotaErr);
    await expect(withProviderRetry(perDayFn)).rejects.toThrow();
    expect(perDayFn).toHaveBeenCalledTimes(1);

    mockGenerateContentStream.mockRejectedValueOnce(dailyQuotaErr);
    await expect(
      streamAnswer({
        sourcesBlock: "<sources />",
        history: [],
        question: "Test?",
        onToken: () => undefined,
      }),
    ).rejects.toThrow();
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);

    const shortRateErr = Object.assign(
      new Error('{"error":{"code":429,"message":"Rate limit hit","details":[{"retryDelay":"2s"}]}}'),
      { status: 429 },
    );
    expect(isDailyQuotaError(shortRateErr)).toBe(false);
    expect(isRetryableProviderError(shortRateErr)).toBe(true);

    let attemptCount = 0;
    const shortFn = vi.fn(async () => {
      attemptCount += 1;
      if (attemptCount === 1) throw shortRateErr;
      return "recovered";
    });
    await expect(withProviderRetry(shortFn)).resolves.toBe("recovered");
    expect(shortFn).toHaveBeenCalledTimes(2);

    // Ingestion daily-quota 429 sets AI_QUOTA_EXCEEDED without retrying
    const user = await signupUser("quota-ingest@example.com");
    const upload = await request(app)
      .post("/api/documents")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("Annual leave is 15 days per year.", "utf8"), "quota.md");
    expect(upload.status).toBe(201);
    const versionId = upload.body.latestVersion.id as string;

    mockEmbedContent.mockRejectedValueOnce(dailyQuotaErr);
    await runIngestionPipeline(versionId);
    expect(mockEmbedContent).toHaveBeenCalledTimes(1);

    const detail = await request(app)
      .get(`/api/documents/${upload.body.id}`)
      .set("Cookie", user.cookies);
    expect(detail.status).toBe(200);
    expect(detail.body.versions[0].status).toBe("FAILED");
    expect(detail.body.versions[0].errorCode).toBe("AI_QUOTA_EXCEEDED");
    expect(detail.body.versions[0].errorMessage).toBe(
      "AI service daily limit reached. Please try again later.",
    );
  });
});
