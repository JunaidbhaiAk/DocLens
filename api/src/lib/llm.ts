import { z } from "zod";
import { PROMPTS } from "../chat/prompts.js";
import { keyDatesResponseSchema, type RawKeyDate } from "../dates/keyDates.schema.js";
import { env } from "../env.js";
import { AppError } from "./errors.js";
import { getGenAiClient, withIngestionLlmSlot } from "./geminiClient.js";
import { logger } from "./logger.js";
import {
  chatJson,
  chatStream,
  chatText,
  chatVision,
  type OpenAiUsage,
} from "./openaiCompat.js";
import { createHedgedStream, type StreamRun } from "./hedgedStream.js";
import { isProviderConfigured, otherProvider, type Provider } from "./providerHealth.js";
import { isDailyQuotaError, isRetryableProviderError } from "./retryPolicy.js";
import { InvalidModelOutputError, withTextFallback } from "./textFallback.js";

export { isDailyQuotaError, isRetryableProviderError };

const OVERVIEW_TIMEOUT_MS = 30_000;
const WATCHOUTS_TIMEOUT_MS = 45_000;
const TRANSCRIBE_TIMEOUT_MS = 30_000;
const REWRITE_TIMEOUT_MS = 30_000;
const ANSWER_TIMEOUT_MS = 60_000;
/** Normal first token: 2 to 3 s. After this much silence the other provider is started as well. */
const ANSWER_HEDGE_AFTER_MS = 8_000;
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

interface TranscribePageBase {
  /** Lazy: the page is rendered to a PNG only when the NIM vision fallback actually runs. */
  renderPng: () => Promise<string>;
}

/** A single-page PDF, sent to Gemini inline as application/pdf. */
interface PdfPageInput extends TranscribePageBase {
  pdfBase64: string;
  pngBase64?: undefined;
}

/**
 * The page already rendered, sent to Gemini inline as image/png. Used for encrypted PDFs, whose
 * page copied with pdf-lib comes out blank.
 */
interface PngPageInput extends TranscribePageBase {
  pdfBase64?: undefined;
  pngBase64: string;
}

export type TranscribePageInput = PdfPageInput | PngPageInput;

export interface TranscribePageResult {
  text: string;
  provider: Provider;
}

// Gemini reads the single-page PDF inline with LLM_MODEL_TRANSCRIBE. NIM vision endpoints take images,
// not application/pdf, so the fallback (LLM_MODEL_VISION_FALLBACK) gets the page rendered to PNG.
export async function transcribePage(input: TranscribePageInput): Promise<TranscribePageResult> {
  let provider: Provider = "gemini";

  const geminiPage =
    input.pngBase64 === undefined
      ? { mimeType: "application/pdf", data: input.pdfBase64 }
      : { mimeType: "image/png", data: input.pngBase64 };

  const runGemini = async (model: string): Promise<string> => {
    const ai = getGenAiClient();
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
                { inlineData: geminiPage },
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
  };

  const runOpenAi = async (model: string): Promise<string> => {
    let png: string;
    try {
      png = await input.renderPng();
    } catch (err) {
      logger.warn({ errName: err instanceof Error ? err.name : "UnknownError" }, "PDF page render failed");
      throw new AppError(500, "PAGE_RENDER_FAILED", "Could not render the PDF page.");
    }
    const startedAt = Date.now();
    const result = await withIngestionLlmSlot(() =>
      chatVision(model, PROMPTS.transcribePage, png, {
        timeoutMs: TRANSCRIBE_TIMEOUT_MS,
        runCall: (fn) => withProviderRetry(fn),
      }),
    );
    logLlmUsage("transcribePage", model, Date.now() - startedAt, fromOpenAiUsage(result.usage));
    if (!result.text) {
      throw new InvalidModelOutputError();
    }
    provider = "openai";
    return result.text;
  };

  const text = await withTextFallback("transcribePage", "gemini", {
    primaryModel: env.LLM_MODEL_TRANSCRIBE,
    fallbackModel: env.LLM_MODEL_VISION_FALLBACK,
    run: { gemini: runGemini, openai: runOpenAi },
  });
  return { text, provider };
}

export async function generateOverview(input: {
  title: string;
  headings: string[];
  excerpt: string;
}): Promise<DocumentOverview> {
  const primary = env.LLM_PROVIDER_FAST;
  if (!isProviderConfigured(primary)) {
    throw new AppError(503, "AI_UNAVAILABLE", "AI service is not configured.");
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

  const runOpenAi = async (model: string): Promise<DocumentOverview> => {
    const startedAt = Date.now();
    const { data, usages } = await chatJson(
      model,
      PROMPTS.generateOverview,
      docContent,
      overviewSchema,
      {
        timeoutMs: OVERVIEW_TIMEOUT_MS,
        runCall: (fn) => withIngestionLlmSlot(() => withProviderRetry(fn)),
      },
    );
    logLlmUsage("overview", model, Date.now() - startedAt, fromOpenAiUsage(usages[usages.length - 1]));
    if (!data) {
      throw new InvalidModelOutputError();
    }
    return data;
  };

  const runGemini = async (model: string): Promise<DocumentOverview> => {
    const ai = getGenAiClient();
    const userPrompt = `${PROMPTS.generateOverview}\n\n${docContent}`;

    for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
      const startedAt = Date.now();
      const { config } = buildModelConfig(model, {
        responseMimeType: "application/json",
        thinkingBudget: 0,
        abortSignal: AbortSignal.timeout(OVERVIEW_TIMEOUT_MS),
      });
      const response = await withIngestionLlmSlot(() =>
        withProviderRetry(() => ai.models.generateContent({ model, contents: userPrompt, config })),
      );
      logLlmUsage("overview", model, Date.now() - startedAt, response.usageMetadata);

      const raw = response.text?.trim();
      if (!raw) {
        continue;
      }
      try {
        const validated = overviewSchema.safeParse(JSON.parse(raw) as unknown);
        if (validated.success) {
          return validated.data;
        }
      } catch {
        // Retry JSON generation once; then the fallback provider gets a turn.
      }
    }
    throw new InvalidModelOutputError();
  };

  return withTextFallback("overview", primary, {
    primaryModel: env.LLM_MODEL_FAST,
    fallbackModel: env.LLM_FALLBACK_MODEL_FAST,
    run: { gemini: runGemini, openai: runOpenAi },
  });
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
  const primary = env.LLM_PROVIDER_REWRITE;
  if (history.length === 0 || !isProviderConfigured(primary) || externalSignal?.aborted) {
    return question;
  }

  const historyLines = history
    .slice(-4)
    .map((turn) => `${turn.role}: ${turn.content}`)
    .join("\n");
  const basePrompt = `Conversation:\n${historyLines}\n\nFollow-up question: ${question}`;

  // A fresh timeout per provider: the primary's 30 s must not leave the fallback pre-aborted.
  const runOpenAi = async (model: string): Promise<string> => {
    const combined = createCombinedAbortSignal(REWRITE_TIMEOUT_MS, externalSignal);
    try {
      const startedAt = Date.now();
      const result = await chatText(model, PROMPTS.rewriteQuery, basePrompt, {
        timeoutMs: REWRITE_TIMEOUT_MS,
        abortSignal: combined.signal,
        runCall: (fn) => withProviderRetry(fn),
      });
      logLlmUsage("rewriteQuery", model, Date.now() - startedAt, fromOpenAiUsage(result.usage));
      const rewritten = cleanRewriteOutput(result.text);
      return rewritten.length > 0 ? rewritten : question;
    } finally {
      combined.cleanup();
    }
  };

  const runGemini = async (model: string): Promise<string> => {
    const combined = createCombinedAbortSignal(REWRITE_TIMEOUT_MS, externalSignal);
    try {
      const startedAt = Date.now();
      const ai = getGenAiClient();
      const { isGemma, config } = buildModelConfig(model, {
        systemInstruction: PROMPTS.rewriteQuery,
        thinkingBudget: 0,
        abortSignal: combined.signal,
      });
      const contents = isGemma ? `${PROMPTS.rewriteQuery}\n\n${basePrompt}` : basePrompt;
      const response = await withProviderRetry(() =>
        ai.models.generateContent({ model, contents, config }),
      );
      logLlmUsage("rewriteQuery", model, Date.now() - startedAt, response.usageMetadata);
      const rewritten = cleanRewriteOutput(response.text ?? "");
      return rewritten.length > 0 ? rewritten : question;
    } finally {
      combined.cleanup();
    }
  };

  try {
    return await withTextFallback("rewriteQuery", primary, {
      primaryModel: env.LLM_MODEL_REWRITE,
      fallbackModel: env.LLM_FALLBACK_MODEL_REWRITE,
      run: { gemini: runGemini, openai: runOpenAi },
      ...(externalSignal ? { signal: externalSignal } : {}),
    });
  } catch {
    return question;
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

  const runOpenAi = async (model: string): Promise<SummarizedChangeTitle[]> => {
    const startedAt = Date.now();
    const { data, usages } = await chatJson(
      model,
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
      model,
      Date.now() - startedAt,
      fromOpenAiUsage(usages[usages.length - 1]),
    );
    if (!data) {
      throw new InvalidModelOutputError();
    }
    return data;
  };

  const runGemini = async (model: string): Promise<SummarizedChangeTitle[]> => {
    const ai = getGenAiClient();
    const prompt = `${PROMPTS.summarizeVersionChanges}\n\n${changesDoc}`;

    for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
      const startedAt = Date.now();
      const { config } = buildModelConfig(model, {
        responseMimeType: "application/json",
        thinkingBudget: 0,
        abortSignal: AbortSignal.timeout(OVERVIEW_TIMEOUT_MS),
      });
      const response = await withIngestionLlmSlot(() =>
        withProviderRetry(() => ai.models.generateContent({ model, contents: prompt, config })),
      );
      logLlmUsage("summarizeVersionChanges", model, Date.now() - startedAt, response.usageMetadata);

      const raw = response.text?.trim();
      if (!raw) {
        continue;
      }
      try {
        const validated = changeTitlesArraySchema.safeParse(JSON.parse(raw) as unknown);
        if (validated.success) {
          return validated.data;
        }
      } catch {
        // Retry malformed JSON once; then the fallback provider gets a turn.
      }
    }
    throw new InvalidModelOutputError();
  };

  try {
    return await withTextFallback("summarizeVersionChanges", env.LLM_PROVIDER_REWRITE, {
      primaryModel: env.LLM_MODEL_REWRITE,
      fallbackModel: env.LLM_FALLBACK_MODEL_REWRITE,
      run: { gemini: runGemini, openai: runOpenAi },
    });
  } catch (err) {
    if (err instanceof InvalidModelOutputError) {
      // Unusable output on every provider: callers fall back to deterministic titles.
      return [];
    }
    throw err;
  }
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
  const unavailable = () =>
    new AppError(503, "AI_UNAVAILABLE", "Watch-outs are temporarily unavailable.");

  const runOpenAi = async (model: string): Promise<RawWatchOutCandidate[]> => {
    const startedAt = Date.now();
    const { data, usages } = await chatJson(
      model,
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
      model,
      Date.now() - startedAt,
      fromOpenAiUsage(usages[usages.length - 1]),
    );
    if (data) {
      return data;
    }
    throw unavailable();
  };

  const runGemini = async (model: string): Promise<RawWatchOutCandidate[]> => {
    const ai = getGenAiClient();
    const prompt = `${PROMPTS.extractWatchOuts}\n\n${docPrompt}`;

    for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
      const startedAt = Date.now();
      const { config } = buildModelConfig(model, {
        responseMimeType: "application/json",
        thinkingBudget: env.LLM_THINKING_WATCHOUTS,
        abortSignal: AbortSignal.timeout(WATCHOUTS_TIMEOUT_MS),
      });
      const response = await withIngestionLlmSlot(() =>
        withProviderRetry(() => ai.models.generateContent({ model, contents: prompt, config })),
      );
      logLlmUsage("extractWatchOuts", model, Date.now() - startedAt, response.usageMetadata);

      const raw = response.text?.trim();
      if (!raw) {
        continue;
      }
      try {
        const validated = rawWatchOutsResponseSchema.safeParse(JSON.parse(raw) as unknown);
        if (validated.success) {
          return validated.data;
        }
      } catch {
        // Retry malformed JSON once before falling back to unavailable state.
      }
    }
    throw unavailable();
  };

  return withTextFallback("extractWatchOuts", env.LLM_PROVIDER_FAST, {
    primaryModel: env.LLM_MODEL_FAST,
    fallbackModel: env.LLM_FALLBACK_MODEL_FAST,
    run: { gemini: runGemini, openai: runOpenAi },
  });
}

/** F5: same retry, fallback and ingestion slot as extractWatchOuts. */
export async function extractKeyDates(input: { title: string; body: string }): Promise<RawKeyDate[]> {
  const title = input.title.replace(/"/g, "'");
  const docPrompt = `<document title="${title}">\n${escapeDocumentTags(input.body)}\n</document>`;

  const runOpenAi = async (model: string): Promise<RawKeyDate[]> => {
    const startedAt = Date.now();
    const { data, usages } = await chatJson(model, PROMPTS.extractKeyDates, docPrompt, keyDatesResponseSchema, {
      timeoutMs: WATCHOUTS_TIMEOUT_MS,
      runCall: (fn) => withIngestionLlmSlot(() => withProviderRetry(fn)),
    });
    logLlmUsage("extractKeyDates", model, Date.now() - startedAt, fromOpenAiUsage(usages[usages.length - 1]));
    if (data) {
      return data;
    }
    throw new InvalidModelOutputError();
  };

  const runGemini = async (model: string): Promise<RawKeyDate[]> => {
    const ai = getGenAiClient();
    const prompt = `${PROMPTS.extractKeyDates}\n\n${docPrompt}`;
    for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
      const startedAt = Date.now();
      const { config } = buildModelConfig(model, {
        responseMimeType: "application/json",
        thinkingBudget: env.LLM_THINKING_WATCHOUTS,
        abortSignal: AbortSignal.timeout(WATCHOUTS_TIMEOUT_MS),
      });
      const response = await withIngestionLlmSlot(() =>
        withProviderRetry(() => ai.models.generateContent({ model, contents: prompt, config })),
      );
      logLlmUsage("extractKeyDates", model, Date.now() - startedAt, response.usageMetadata);
      try {
        const validated = keyDatesResponseSchema.safeParse(JSON.parse(response.text ?? "") as unknown);
        if (validated.success) {
          return validated.data;
        }
      } catch {
        // Retry empty or malformed JSON once before falling back.
      }
    }
    throw new InvalidModelOutputError();
  };

  return withTextFallback("extractKeyDates", env.LLM_PROVIDER_FAST, {
    primaryModel: env.LLM_MODEL_FAST,
    fallbackModel: env.LLM_FALLBACK_MODEL_FAST,
    run: { gemini: runGemini, openai: runOpenAi },
  });
}

const FIND_ALL_TIMEOUT_MS = 45_000;

// After the user's stop, a retry would only delay the stop. A plain Error is not retryable.
function stopGuard<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): () => Promise<T> {
  return () => {
    if (signal?.aborted) {
      throw new Error("Stopped by the user");
    }
    return fn();
  };
}

const rawFindAllItemSchema = z.object({
  sourceId: z.coerce.number().int().positive(),
  quote: z.string().trim().min(1).max(1000),
  label: z.string().trim().max(200).optional().default(""),
});

export type RawFindAllItem = z.infer<typeof rawFindAllItemSchema>;

export interface FindAllExtraction {
  items: RawFindAllItem[];
  /** Entries the model returned that were discarded (malformed, too long, or past 100). */
  dropped: number;
}

const MAX_ITEMS_PER_BATCH = 100;

// One malformed item must not cost the whole batch: keep the items that parse, and count the rest
// so the caller can say the batch was not fully read.
const findAllResponseSchema = z.union([
  z.array(z.unknown()),
  z.object({ items: z.array(z.unknown()) }).transform((v) => v.items),
]).transform((list): FindAllExtraction => {
  const items = list.slice(0, MAX_ITEMS_PER_BATCH).flatMap((entry) => {
    const parsed = rawFindAllItemSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  return { items, dropped: list.length - items.length };
});

/**
 * Find all (F3): one batch of passages in, the matching items out. Runs inside the chat request, so
 * it uses the in-request retry and its own caller-side concurrency limit, never the ingestion slot.
 * Throws when both providers fail; the caller counts that batch as unread.
 */
export async function extractFindAllItems(input: {
  question: string;
  sourcesBlock: string;
  signal?: AbortSignal;
}): Promise<FindAllExtraction> {
  const userText = `${input.sourcesBlock}\n\n<question>\n${input.question.replace(/<\/?(question|sources?)>/gi, "")}\n</question>`;

  const runOpenAi = async (model: string): Promise<FindAllExtraction> => {
    const combined = createCombinedAbortSignal(FIND_ALL_TIMEOUT_MS, input.signal);
    try {
      const startedAt = Date.now();
      const { data, usages } = await chatJson(model, PROMPTS.findAllExtract, userText, findAllResponseSchema, {
        timeoutMs: FIND_ALL_TIMEOUT_MS,
        abortSignal: combined.signal,
        runCall: (fn) => withProviderRetry(stopGuard(input.signal, fn)),
      });
      logLlmUsage("findAllExtract", model, Date.now() - startedAt, fromOpenAiUsage(usages[usages.length - 1]));
      if (data) {
        return data;
      }
      throw new InvalidModelOutputError();
    } finally {
      combined.cleanup();
    }
  };

  const runGemini = async (model: string): Promise<FindAllExtraction> => {
    const ai = getGenAiClient();
    const prompt = `${PROMPTS.findAllExtract}\n\n${userText}`;
    for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
      const combined = createCombinedAbortSignal(FIND_ALL_TIMEOUT_MS, input.signal);
      try {
        const startedAt = Date.now();
        const { config } = buildModelConfig(model, {
          responseMimeType: "application/json",
          thinkingBudget: env.LLM_THINKING_WATCHOUTS,
          abortSignal: combined.signal,
        });
        const response = await withProviderRetry(
          stopGuard(input.signal, () => ai.models.generateContent({ model, contents: prompt, config })),
        );
        logLlmUsage("findAllExtract", model, Date.now() - startedAt, response.usageMetadata);
        const raw = response.text?.trim();
        if (!raw) {
          continue;
        }
        try {
          const validated = findAllResponseSchema.safeParse(JSON.parse(raw) as unknown);
          if (validated.success) {
            return validated.data;
          }
        } catch {
          // Retry malformed JSON once before falling back.
        }
      } finally {
        combined.cleanup();
      }
    }
    throw new InvalidModelOutputError();
  };

  return withTextFallback("findAllExtract", env.LLM_PROVIDER_FAST, {
    primaryModel: env.LLM_MODEL_FAST,
    fallbackModel: env.LLM_FALLBACK_MODEL_FAST,
    run: { gemini: runGemini, openai: runOpenAi },
    ...(input.signal ? { signal: input.signal } : {}),
  });
}

const rerankSchema = z.object({ order: z.array(z.number().int().positive()).max(60) });

/**
 * Source ids of a search result, best first, or null when no usable order came in time. The time
 * limit covers both providers together and counts as the caller's own stop: a slow answer here must
 * not mark a provider down just before the real answer needs it. No retries, for the same reason.
 */
export async function rerankChunks(input: {
  question: string;
  sourcesBlock: string;
  signal?: AbortSignal;
}): Promise<number[] | null> {
  const userText = `${input.sourcesBlock}\n\n<question>\n${input.question.replace(/<\/?(question|sources?)>/gi, "")}\n</question>`;
  const combined = createCombinedAbortSignal(env.RERANK_TIMEOUT_MS, input.signal);
  const { signal } = combined;

  const runOpenAi = async (model: string): Promise<number[]> => {
    const startedAt = Date.now();
    const { data, usages } = await chatJson(model, PROMPTS.rerank, userText, rerankSchema, {
      abortSignal: signal,
      temperature: 0,
    });
    logLlmUsage("rerank", model, Date.now() - startedAt, fromOpenAiUsage(usages[usages.length - 1]));
    if (!data) {
      throw new InvalidModelOutputError();
    }
    return data.order;
  };

  const runGemini = async (model: string): Promise<number[]> => {
    const startedAt = Date.now();
    const { config } = buildModelConfig(model, {
      responseMimeType: "application/json",
      thinkingBudget: 0,
      abortSignal: signal,
    });
    const response = await getGenAiClient().models.generateContent({
      model,
      contents: `${PROMPTS.rerank}\n\n${userText}`,
      config,
    });
    logLlmUsage("rerank", model, Date.now() - startedAt, response.usageMetadata);
    return rerankSchema.parse(JSON.parse(response.text ?? "")).order;
  };

  try {
    return await withTextFallback("rerank", env.LLM_PROVIDER_FAST, {
      primaryModel: env.LLM_MODEL_FAST,
      fallbackModel: env.LLM_FALLBACK_MODEL_FAST,
      run: { gemini: runGemini, openai: runOpenAi },
      signal,
    });
  } catch {
    return null;
  } finally {
    combined.cleanup();
  }
}

export async function streamAnswer(params: {
  sourcesBlock: string;
  history: ChatTurn[];
  question: string;
  onToken: (text: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const userMessageText = `${params.sourcesBlock}\n\n<question>\n${params.question.replace(/<\/?(question|sources?)>/gi, "")}\n</question>`;

  const runOpenAiStream: StreamRun = async (model, emit, signal) => {
    const startedAt = Date.now();
    const result = await chatStream(
      model,
      PROMPTS.answer,
      params.history,
      userMessageText,
      emit,
      signal,
      ANSWER_TIMEOUT_MS,
    );
    logLlmUsage("answer", model, Date.now() - startedAt, fromOpenAiUsage(result.usage));
  };

  const runGeminiStream: StreamRun = async (model, emit, signal) => {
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
    const combined = createCombinedAbortSignal(ANSWER_TIMEOUT_MS, signal);
    try {
      const { isGemma, config } = buildModelConfig(model, {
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
        model,
        contents: streamContents,
        config,
      });

      for await (const chunk of stream) {
        if (chunk.usageMetadata) {
          usageMeta = chunk.usageMetadata;
        }
        if (signal.aborted) {
          break;
        }
        const text = chunk.text;
        if (text) {
          emit(text);
        }
      }
      logLlmUsage("answer", model, Date.now() - startedAt, usageMeta);
    } finally {
      combined.cleanup();
    }
  };

  // In-request retries stay per provider; the fallback provider only runs after they are spent.
  const withRetries =
    (runStream: StreamRun): StreamRun =>
    async (model, emit, signal) => {
      let emittedAny = false;
      const trackedEmit = (text: string) => {
        emittedAny = true;
        emit(text);
      };
      let lastError: unknown;
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          await runStream(model, trackedEmit, signal);
          return;
        } catch (err) {
          lastError = err;
          if (
            signal.aborted ||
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
    };

  const primary = env.LLM_PROVIDER_ANSWER;
  const fallbackModel = env.LLM_FALLBACK_MODEL_ANSWER;
  const primaryIsGemini = primary === "gemini";
  const stream = createHedgedStream({
    runs: { gemini: withRetries(runGeminiStream), openai: withRetries(runOpenAiStream) },
    models: {
      gemini: primaryIsGemini ? env.LLM_MODEL_ANSWER : fallbackModel,
      openai: primaryIsGemini ? fallbackModel : env.LLM_MODEL_ANSWER,
    },
    canHedge:
      fallbackModel.trim() !== "" &&
      isProviderConfigured(primary) &&
      isProviderConfigured(otherProvider(primary)),
    hedgeAfterMs: ANSWER_HEDGE_AFTER_MS,
    onToken: params.onToken,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  try {
    return await withTextFallback("answer", primary, {
      primaryModel: env.LLM_MODEL_ANSWER,
      fallbackModel,
      run: { gemini: () => stream.run("gemini"), openai: () => stream.run("openai") },
      // Never stream two answers into one reply: after the first token the error path stays as it was.
      canFallback: () => !stream.hasEmitted(),
      ...(params.signal ? { signal: params.signal } : {}),
    });
  } finally {
    stream.dispose();
  }
}
