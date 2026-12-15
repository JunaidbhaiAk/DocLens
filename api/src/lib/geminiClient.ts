import { GoogleGenAI } from "@google/genai";
import { env } from "../env.js";
import { AppError } from "./errors.js";

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = "";

export function getGenAiClient(): GoogleGenAI {
  if (!env.GEMINI_API_KEY) {
    throw new AppError(503, "AI_UNAVAILABLE", "AI service is not configured.");
  }
  if (!cachedClient || cachedApiKey !== env.GEMINI_API_KEY) {
    cachedClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    cachedApiKey = env.GEMINI_API_KEY;
  }
  return cachedClient;
}

let inFlightIngestionLlm = 0;
const waitQueue: Array<() => void> = [];

export async function withIngestionLlmSlot<T>(fn: () => Promise<T>): Promise<T> {
  const limit = env.LLM_MAX_CONCURRENT;
  if (inFlightIngestionLlm >= limit) {
    await new Promise<void>((resolve) => {
      waitQueue.push(resolve);
    });
  }
  inFlightIngestionLlm += 1;
  try {
    return await fn();
  } finally {
    inFlightIngestionLlm -= 1;
    const next = waitQueue.shift();
    if (next) {
      next();
    }
  }
}
