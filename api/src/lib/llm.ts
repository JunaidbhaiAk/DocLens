import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { PROMPTS } from "../chat/prompts.js";
import { env } from "../env.js";
import { AppError } from "./errors.js";

const OVERVIEW_TIMEOUT_MS = 30_000;
const TRANSCRIBE_TIMEOUT_MS = 30_000;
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

function getClient(): GoogleGenAI {
  if (!env.GEMINI_API_KEY) {
    throw new AppError(503, "AI_UNAVAILABLE", "AI service is not configured.");
  }
  return new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
}

export function isRetryableProviderError(err: unknown): boolean {
  if (err instanceof AppError) {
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
    const code = (err as { code?: unknown }).code;
    if (
      typeof code === "string" &&
      ["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(
        code,
      )
    ) {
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

export async function transcribePage(pdfBase64: string): Promise<string> {
  const ai = getClient();
  const response = await withProviderRetry(() =>
    ai.models.generateContent({
      model: env.LLM_MODEL_FAST,
      contents: [
        {
          role: "user",
          parts: [
            { text: PROMPTS.transcribePage },
            { inlineData: { mimeType: "application/pdf", data: pdfBase64 } },
          ],
        },
      ],
      config: {
        abortSignal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      },
    }),
  );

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
  if (!env.GEMINI_API_KEY) {
    return null;
  }

  const ai = getClient();
  const safeExcerpt = escapeDocumentTags(input.excerpt);
  const headingsBlock =
    input.headings.length > 0 ? input.headings.join("\n") : "(no explicit headings)";

  const userPrompt = `${PROMPTS.generateOverview}

<document title="${input.title.replace(/"/g, "'")}">
Headings:
${headingsBlock}

Excerpt:
${safeExcerpt}
</document>`;

  for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
    try {
      const response = await withProviderRetry(() =>
        ai.models.generateContent({
          model: env.LLM_MODEL_FAST,
          contents: userPrompt,
          config: {
            responseMimeType: "application/json",
            abortSignal: AbortSignal.timeout(OVERVIEW_TIMEOUT_MS),
          },
        }),
      );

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
