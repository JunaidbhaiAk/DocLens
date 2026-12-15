import { z } from "zod";
import { PROMPTS } from "../chat/prompts.js";
import { env } from "../env.js";
import { AppError } from "./errors.js";
import { getGenAiClient, withIngestionLlmSlot } from "./geminiClient.js";
import { logger } from "./logger.js";
import {
  chatJson,
  chatStream,
  chatText,
  type OpenAiUsage,
} from "./openaiCompat.js";

const OVERVIEW_TIMEOUT_MS = 30_000;
const WATCHOUTS_TIMEOUT_MS = 45_000;
const TRANSCRIBE_TIMEOUT_MS = 30_000;
const REWRITE_TIMEOUT_MS = 30_000;
const ANSWER_TIMEOUT_MS = 60_000;
const MAX_RETRIES = 3;

export const overviewSchema = z.object({
  summary: z
    .string()
    .trim()
    .min(1)
    .refine((val) => val.split(/\s+/).filter(Boolean).length <= 120, {
      message: "Summary exceeds 120 words",
    }),
  keyTopics: z.array(z.string().trim().min(1)).min(1).max(8),
  suggestedQuestions: z.array(z.string().trim().min(1)).length(5),
});

export type DocumentOverview = z.infer<typeof overviewSchema>;

export interface ChatTurn {
  role: "USER" | "ASSISTANT";
  content: string;
}

export function isDailyQuotaError(err: unknown, depth = 0): boolean {
  if (err instanceof AppError) {
    return err.code === "AI_QUOTA_EXCEEDED";
  }
  if (typeof err === "object" && err !== null) {
    const status =
      (err as { status?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
    const message = (err as { message?: unknown }).message;
    const details = (err as { details?: unknown }).details;
    const text = [
      typeof message === "string" ? message : "",
      details !== undefined ? JSON.stringify(details) : "",
    ]
      .filter(Boolean)
      .join(" ");

    const is429 = status === 429 || /"code"\s*:\s*429\b|\bstatus\s*[:=]\s*429\b/i.test(text);
    if (is429) {
      const retryAfterSeconds = (err as { retryAfterSeconds?: unknown }).retryAfterSeconds;
      if (typeof retryAfterSeconds === "number" && retryAfterSeconds > 60) {
        return true;
      }
      if (/\b(?:per[\s-]*day|requestsperday|daily\s+limit|GenerateRequestsPerDay)\b/i.test(text)) {
        return true;
      }
      const secMatch = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(text);
      if (secMatch?.[1] && Number(secMatch[1]) > 60) {
        return true;
      }
      const retryInMatch = /retry in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i.exec(text);
      if (retryInMatch) {
        const hours = Number(retryInMatch[1] ?? 0);
        const mins = Number(retryInMatch[2] ?? 0);
        const secs = Number(retryInMatch[3] ?? 0);
        if (hours * 3600 + mins * 60 + secs > 60) {
          return true;
        }
      }
    }

    const cause = (err as { cause?: unknown }).cause;
    if (depth < 2 && cause && isDailyQuotaError(cause, depth + 1)) {
      return true;
    }
  }
  return false;
}

export function isRetryableProviderError(err: unknown, depth = 0): boolean {
  if (isDailyQuotaError(err)) {
    return false;
  }
  if (err instanceof AppError) {
    if (err.code === "AI_UNAVAILABLE") {
      return false;
    }
    return err.statusCode === 429 || err.statusCode >= 500;
  }
  if (typeof err === "object" && err !== null) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && (status === 429 || status >= 500)) {
      return true;
    }
    const name = (err as { name?: unknown }).name;
    if (name === "AbortError" || name === "TimeoutError" || name === "FetchError") {
      return true;
    }
    const message = (err as { message?: unknown }).message;
    if (name === "TypeError" && typeof message === "string" && /fetch failed/i.test(message)) {
      return true;
    }
    const code = (err as { code?: unknown }).code;
    if (
      typeof code === "string" &&
      ["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"].includes(
        code,
      )
    ) {
      return true;
    }
    const cause = (err as { cause?: unknown }).cause;
    if (depth < 2 && cause && isRetryableProviderError(cause, depth + 1)) {
      return true;
    }
  }
  return false;
}

export async function withProviderRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === MAX_RETRIES || !isRetryableProviderError(err)) {
        throw err;
      }
      const delayMs = 500 * 2 ** attempt + Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

function escapeDocumentTags(text: string): string {
  return text.replace(/<\/document>/gi, "<\\/document>");
}

interface UsageMetaLike {
  promptTokenCount?: number | undefined;
  candidatesTokenCount?: number | undefined;
  thoughtsTokenCount?: number | undefined;
}

const modelCallCounts = new Map<string, number>();

export interface ModelConfigOptions {
  systemInstruction?: string;
  responseMimeType?: string;
  thinkingBudget?: number;
  abortSignal?: AbortSignal;
}

export interface BuiltModelConfig {
  isGemma: boolean;
  config: {
    systemInstruction?: string;
    responseMimeType?: string;
    thinkingConfig?: { thinkingBudget: number };
    abortSignal?: AbortSignal;
  };
}

export function buildModelConfig(model: string, opts: ModelConfigOptions): BuiltModelConfig {
  const isGemma = model.startsWith("gemma-");
  const config: BuiltModelConfig["config"] = {};
  if (opts.abortSignal) {
    config.abortSignal = opts.abortSignal;
  }
  if (!isGemma) {
    if (opts.systemInstruction !== undefined) {
      config.systemInstruction = opts.systemInstruction;
    }
    if (opts.responseMimeType !== undefined) {
      config.responseMimeType = opts.responseMimeType;
    }
    if (opts.thinkingBudget !== undefined) {
      config.thinkingConfig = { thinkingBudget: opts.thinkingBudget };
    }
  }
  return { isGemma, config };
}

function cleanRewriteOutput(raw: string): string {
  let cleaned = raw.trim();
  const fenceMatch = /^```[a-zA-Z0-9_-]*\s*\r?\n([\s\S]*?)\r?\n?```$/.exec(cleaned);
  if (fenceMatch?.[1]) {
    cleaned = fenceMatch[1].trim();
  }
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function logLlmUsage(
  op: string,
  model: string,
  latencyMs: number,
  usage?: UsageMetaLike,
): void {
  const modelCallCount = (modelCallCounts.get(model) ?? 0) + 1;
  modelCallCounts.set(model, modelCallCount);
  logger.info(
    {
      op,
      model,
      modelCallCount,
      latencyMs,
      promptTokenCount: usage?.promptTokenCount ?? null,
      candidatesTokenCount: usage?.candidatesTokenCount ?? null,
      thoughtsTokenCount: usage?.thoughtsTokenCount ?? null,
    },
    "LLM call completed",
  );
}

function fromOpenAiUsage(usage?: OpenAiUsage): UsageMetaLike | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    promptTokenCount: usage.promptTokens,
    candidatesTokenCount: usage.completionTokens,
    thoughtsTokenCount: usage.reasoningTokens,
  };
}

// PDF page transcription ALWAYS uses Gemini with LLM_MODEL_TRANSCRIBE (never LLM_MODEL_FAST or provider envs)
// because NVIDIA NIM vision endpoints accept images, not raw application/pdf payloads.
export async function transcribePage(pdfBase64: string): Promise<string> {
  const ai = getGenAiClient();
  const model = env.LLM_MODEL_TRANSCRIBE;
  const startedAt = Date.now();
  const { config } = buildModelConfig(model, {
    thinkingBudget: 0,
    abortSignal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
  });
  const response = await withIngestionLlmSlot(() =>
    withProviderRetry(() =>
      ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              { text: PROMPTS.transcribePage },
              { inlineData: { mimeType: "application/pdf", data: pdfBase64 } },
            ],
          },
        ],
        config,
      }),
    ),
  );
  logLlmUsage("transcribePage", model, Date.now() - startedAt, response.usageMetadata);

  const text = response.text?.trim() ?? "";
  if (!text) {
    throw new AppError(503, "AI_UNAVAILABLE", "Empty transcription response.");
  }
  return text;
}

export async function generateOverview(input: {
  title: string;
  headings: string[];
  excerpt: string;
}): Promise<DocumentOverview | null> {
  const isOpenAi = env.LLM_PROVIDER_FAST === "openai";
  if ((isOpenAi && !env.OPENAI_API_KEY) || (!isOpenAi && !env.GEMINI_API_KEY)) {
    return null;
  }

  const safeExcerpt = escapeDocumentTags(input.excerpt);
  const headingsBlock =
    input.headings.length > 0 ? input.headings.join("\n") : "(no explicit headings)";

  const docContent = `<document title="${input.title.replace(/"/g, "'")}">
Headings:
${headingsBlock}

Excerpt:
${safeExcerpt}
</document>`;

  if (isOpenAi) {
    try {
      const startedAt = Date.now();
      const { data, usages } = await chatJson(
        env.LLM_MODEL_FAST,
        PROMPTS.generateOverview,
        docContent,
        overviewSchema,
        {
          timeoutMs: OVERVIEW_TIMEOUT_MS,
          runCall: (fn) => withIngestionLlmSlot(() => withProviderRetry(fn)),
        },
      );
      logLlmUsage(
        "overview",
        env.LLM_MODEL_FAST,
        Date.now() - startedAt,
        fromOpenAiUsage(usages[usages.length - 1]),
      );
      return data;
    } catch {
      return null;
    }
  }

  const ai = getGenAiClient();
  const userPrompt = `${PROMPTS.generateOverview}\n\n${docContent}`;

  for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
    try {
      const startedAt = Date.now();
      const { config } = buildModelConfig(env.LLM_MODEL_FAST, {
        responseMimeType: "application/json",
        thinkingBudget: 0,
        abortSignal: AbortSignal.timeout(OVERVIEW_TIMEOUT_MS),
      });
      const response = await withIngestionLlmSlot(() =>
        withProviderRetry(() =>
          ai.models.generateContent({
            model: env.LLM_MODEL_FAST,
            contents: userPrompt,
            config,
          }),
        ),
      );
      logLlmUsage("overview", env.LLM_MODEL_FAST, Date.now() - startedAt, response.usageMetadata);

      const raw = response.text?.trim();
      if (!raw) {
        continue;
      }
      const parsedJson: unknown = JSON.parse(raw);
      const validated = overviewSchema.safeParse(parsedJson);
      if (validated.success) {
        return validated.data;
      }
    } catch {
      // Retry JSON generation once; otherwise degrade gracefully to null overview.
    }
  }

  return null;
}

function createCombinedAbortSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Timeout")), timeoutMs);

  const onAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onAbort);
    },
  };
}

export async function rewriteQuery(
  history: ChatTurn[],
  question: string,
  externalSignal?: AbortSignal,
): Promise<string> {
  const isOpenAi = env.LLM_PROVIDER_REWRITE === "openai";
  const hasKey = isOpenAi ? Boolean(env.OPENAI_API_KEY) : Boolean(env.GEMINI_API_KEY);
  if (history.length === 0 || !hasKey || externalSignal?.aborted) {
    return question;
  }

  const combined = createCombinedAbortSignal(REWRITE_TIMEOUT_MS, externalSignal);
  try {
    const historyLines = history
      .slice(-4)
      .map((turn) => `${turn.role}: ${turn.content}`)
      .join("\n");
    const basePrompt = `Conversation:\n${historyLines}\n\nFollow-up question: ${question}`;
    const startedAt = Date.now();

    if (isOpenAi) {
      const result = await chatText(
        env.LLM_MODEL_REWRITE,
        PROMPTS.rewriteQuery,
        basePrompt,
        {
          timeoutMs: REWRITE_TIMEOUT_MS,
          abortSignal: combined.signal,
          runCall: (fn) => withProviderRetry(fn),
        },
      );
      logLlmUsage(
        "rewriteQuery",
        env.LLM_MODEL_REWRITE,
        Date.now() - startedAt,
        fromOpenAiUsage(result.usage),
      );
      const rewritten = cleanRewriteOutput(result.text);
      return rewritten.length > 0 ? rewritten : question;
    }

    const ai = getGenAiClient();
    const { isGemma, config } = buildModelConfig(env.LLM_MODEL_REWRITE, {
      systemInstruction: PROMPTS.rewriteQuery,
      thinkingBudget: 0,
      abortSignal: combined.signal,
    });
    const contents = isGemma ? `${PROMPTS.rewriteQuery}\n\n${basePrompt}` : basePrompt;

    const response = await withProviderRetry(() =>
      ai.models.generateContent({
        model: env.LLM_MODEL_REWRITE,
        contents,
        config,
      }),
    );
    logLlmUsage("rewriteQuery", env.LLM_MODEL_REWRITE, Date.now() - startedAt, response.usageMetadata);

    const rewritten = cleanRewriteOutput(response.text ?? "");
    return rewritten.length > 0 ? rewritten : question;
  } catch {
    return question;
  } finally {
    combined.cleanup();
  }
}

const changeTitleSchema = z.object({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1).max(120),
  numberLabel: z.string().trim().max(80).nullable().optional(),
});

const changeTitlesArraySchema = z.array(changeTitleSchema);
const changeTitlesResponseSchema = z.union([
  changeTitlesArraySchema,
  z.object({ items: changeTitlesArraySchema }).transform((v) => v.items),
]);

export interface SummarizeChangeInput {
  id: string;
  kind: "NUMBERS" | "CHANGED" | "ADDED" | "REMOVED";
  fallbackTitle: string;
  sectionPath: string | null;
  oldQuote: string | null;
  newQuote: string | null;
  numberLabel: string | null;
  numberOld: string | null;
  numberNew: string | null;
}

export type SummarizedChangeTitle = z.infer<typeof changeTitleSchema>;

export async function summarizeVersionChanges(
  diffs: SummarizeChangeInput[],
): Promise<SummarizedChangeTitle[]> {
  if (diffs.length === 0) {
    return [];
  }
  const payload = diffs.map((d) => ({
    id: d.id,
    kind: d.kind,
    section: d.sectionPath ?? "None",
    old: d.oldQuote ? d.oldQuote.slice(0, 300) : null,
    new: d.newQuote ? d.newQuote.slice(0, 300) : null,
    numberOld: d.numberOld,
    numberNew: d.numberNew,
  }));
  const safeJson = JSON.stringify(payload).replace(/<\/changes>/gi, "<\\/changes>");
  const changesDoc = `<changes>\n${safeJson}\n</changes>`;

  if (env.LLM_PROVIDER_REWRITE === "openai") {
    const startedAt = Date.now();
    const { data, usages } = await chatJson(
      env.LLM_MODEL_REWRITE,
      `${PROMPTS.summarizeVersionChanges}\n\nJSON object mode is active: return {"items": [...]} where "items" holds the JSON array.`,
      changesDoc,
      changeTitlesResponseSchema,
      {
        timeoutMs: OVERVIEW_TIMEOUT_MS,
        runCall: (fn) => withIngestionLlmSlot(() => withProviderRetry(fn)),
      },
    );
    logLlmUsage(
      "summarizeVersionChanges",
      env.LLM_MODEL_REWRITE,
      Date.now() - startedAt,
      fromOpenAiUsage(usages[usages.length - 1]),
    );
    return data ?? [];
  }

  const ai = getGenAiClient();
  const prompt = `${PROMPTS.summarizeVersionChanges}\n\n${changesDoc}`;

  for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
    const startedAt = Date.now();
    const { config } = buildModelConfig(env.LLM_MODEL_REWRITE, {
      responseMimeType: "application/json",
      thinkingBudget: 0,
      abortSignal: AbortSignal.timeout(OVERVIEW_TIMEOUT_MS),
    });
    const response = await withIngestionLlmSlot(() =>
      withProviderRetry(() =>
        ai.models.generateContent({
          model: env.LLM_MODEL_REWRITE,
          contents: prompt,
          config,
        }),
      ),
    );
    logLlmUsage(
      "summarizeVersionChanges",
      env.LLM_MODEL_REWRITE,
      Date.now() - startedAt,
      response.usageMetadata,
    );

    const raw = response.text?.trim();
    if (!raw) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const validated = changeTitlesArraySchema.safeParse(parsed);
      if (validated.success) {
        return validated.data;
      }
    } catch {
      // Retry malformed JSON once; if still unparseable, fall back cleanly to deterministic titles.
    }
  }

  return [];
}

const rawWatchOutCategorySchema = z.enum([
  "NOT_COVERED",
  "COSTS_AND_PENALTIES",
  "DEADLINES",
  "RENEWALS_AND_LOCK_INS",
  "YOUR_OBLIGATIONS",
  "LIMITS_AND_CAPS",
]);

export const rawWatchOutCandidateSchema = z.object({
  category: rawWatchOutCategorySchema,
  title: z.string().trim().min(1).max(200),
  quote: z.string().trim().min(1).max(1000),
  page: z.number().int().positive().nullable().optional(),
  keyFigures: z.array(z.string().trim().min(1).max(80)).max(10).optional().default([]),
  limitsQuote: z.string().trim().min(1).max(1000).nullable().optional(),
  limitsPage: z.number().int().positive().nullable().optional(),
  question: z.string().trim().min(1).max(300).optional(),
});

export type RawWatchOutCandidate = z.infer<typeof rawWatchOutCandidateSchema>;

const rawWatchOutsResponseSchema = z.union([
  z.array(rawWatchOutCandidateSchema).max(40),
  z.object({ items: z.array(rawWatchOutCandidateSchema).max(40) }).transform((v) => v.items),
  z.object({ watchOuts: z.array(rawWatchOutCandidateSchema).max(40) }).transform((v) => v.watchOuts),
]);

export async function extractWatchOuts(input: {
  title: string;
  body: string;
}): Promise<RawWatchOutCandidate[]> {
  if (!input.body.trim()) {
    return [];
  }
  const safeBody = escapeDocumentTags(input.body);
  const safeTitle = input.title.replace(/"/g, "'");
  const docPrompt = `<document title="${safeTitle}">\n${safeBody}\n</document>`;

  if (env.LLM_PROVIDER_FAST === "openai") {
    const startedAt = Date.now();
    const { data, usages } = await chatJson(
      env.LLM_MODEL_FAST,
      `${PROMPTS.extractWatchOuts}\n\nJSON object mode is active: return {"items": [...]} where "items" holds the watch-out JSON array (or {"items": []} if none).`,
      docPrompt,
      rawWatchOutsResponseSchema,
      {
        timeoutMs: WATCHOUTS_TIMEOUT_MS,
        runCall: (fn) => withIngestionLlmSlot(() => withProviderRetry(fn)),
      },
    );
    logLlmUsage(
      "extractWatchOuts",
      env.LLM_MODEL_FAST,
      Date.now() - startedAt,
      fromOpenAiUsage(usages[usages.length - 1]),
    );
    if (data) {
      return data;
    }
    throw new AppError(503, "AI_UNAVAILABLE", "Watch-outs are temporarily unavailable.");
  }

  const ai = getGenAiClient();
  const prompt = `${PROMPTS.extractWatchOuts}\n\n${docPrompt}`;

  for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
    const startedAt = Date.now();
    const { config } = buildModelConfig(env.LLM_MODEL_FAST, {
      responseMimeType: "application/json",
      thinkingBudget: env.LLM_THINKING_WATCHOUTS,
      abortSignal: AbortSignal.timeout(WATCHOUTS_TIMEOUT_MS),
    });
    const response = await withIngestionLlmSlot(() =>
      withProviderRetry(() =>
        ai.models.generateContent({
          model: env.LLM_MODEL_FAST,
          contents: prompt,
          config,
        }),
      ),
    );
    logLlmUsage(
      "extractWatchOuts",
      env.LLM_MODEL_FAST,
      Date.now() - startedAt,
      response.usageMetadata,
    );

    const raw = response.text?.trim();
    if (!raw) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const validated = rawWatchOutsResponseSchema.safeParse(parsed);
      if (validated.success) {
        return validated.data;
      }
    } catch {
      // Retry malformed JSON once before falling back to unavailable state.
    }
  }

  throw new AppError(503, "AI_UNAVAILABLE", "Watch-outs are temporarily unavailable.");
}

export async function streamAnswer(params: {
  sourcesBlock: string;
  history: ChatTurn[];
  question: string;
  onToken: (text: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const userMessageText = `${params.sourcesBlock}\n\n<question>\n${params.question.replace(/<\/?(question|sources?)>/gi, "")}\n</question>`;
  let emittedAny = false;
  let fullText = "";

  const runOpenAiStream = async () => {
    const startedAt = Date.now();
    const result = await chatStream(
      env.LLM_MODEL_ANSWER,
      PROMPTS.answer,
      params.history,
      userMessageText,
      (token) => {
        emittedAny = true;
        fullText += token;
        params.onToken(token);
      },
      params.signal,
      ANSWER_TIMEOUT_MS,
    );
    logLlmUsage(
      "answer",
      env.LLM_MODEL_ANSWER,
      Date.now() - startedAt,
      fromOpenAiUsage(result.usage),
    );
  };

  const runGeminiStream = async () => {
    const ai = getGenAiClient();
    const contents = [
      ...params.history.slice(-4).map((turn) => ({
        role: turn.role === "USER" ? ("user" as const) : ("model" as const),
        parts: [{ text: turn.content }],
      })),
      {
        role: "user" as const,
        parts: [{ text: userMessageText }],
      },
    ];
    const startedAt = Date.now();
    let usageMeta: UsageMetaLike | undefined;
    const combined = createCombinedAbortSignal(ANSWER_TIMEOUT_MS, params.signal);
    try {
      const { isGemma, config } = buildModelConfig(env.LLM_MODEL_ANSWER, {
        systemInstruction: PROMPTS.answer,
        thinkingBudget: env.LLM_THINKING_ANSWER,
        abortSignal: combined.signal,
      });
      const streamContents = isGemma
        ? contents.map((turn, idx) =>
            idx === 0 && turn.role === "user"
              ? {
                  ...turn,
                  parts: [{ text: `${PROMPTS.answer}\n\n${turn.parts[0]?.text ?? ""}` }],
                }
              : turn,
          )
        : contents;

      const stream = await ai.models.generateContentStream({
        model: env.LLM_MODEL_ANSWER,
        contents: streamContents,
        config,
      });

      for await (const chunk of stream) {
        if (chunk.usageMetadata) {
          usageMeta = chunk.usageMetadata;
        }
        if (params.signal?.aborted) {
          break;
        }
        const text = chunk.text;
        if (text) {
          emittedAny = true;
          fullText += text;
          params.onToken(text);
        }
      }
      logLlmUsage("answer", env.LLM_MODEL_ANSWER, Date.now() - startedAt, usageMeta);
    } finally {
      combined.cleanup();
    }
  };

  const runStream = env.LLM_PROVIDER_ANSWER === "openai" ? runOpenAiStream : runGeminiStream;

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      await runStream();
      return fullText;
    } catch (err) {
      lastError = err;
      if (
        params.signal?.aborted ||
        emittedAny ||
        attempt === MAX_RETRIES ||
        !isRetryableProviderError(err)
      ) {
        throw err;
      }
      const delayMs = 500 * 2 ** attempt + Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError;
}
