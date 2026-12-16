import type { z } from "zod";
import { env } from "../env.js";
import { AppError } from "./errors.js";

export interface OpenAiUsage {
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
}

export interface ChatTextResult {
  text: string;
  usage?: OpenAiUsage;
}

export interface ChatTurnInput {
  role: "USER" | "ASSISTANT";
  content: string;
}

export interface OpenAiRequestOpts {
  temperature?: number;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  runCall?: <T>(fn: () => Promise<T>) => Promise<T>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const STREAM_TIMEOUT_MS = 60_000;

const REASONING_OFF_BY_PREFIX: ReadonlyArray<
  readonly [prefix: string, fields: Record<string, unknown>]
> = [
  ["z-ai/glm", { chat_template_kwargs: { enable_thinking: false } }],
  ["nvidia/nemotron", { chat_template_kwargs: { enable_thinking: false } }],
];

export function getReasoningOffFields(model: string): Record<string, unknown> {
  const lower = model.toLowerCase();
  for (const [prefix, fields] of REASONING_OFF_BY_PREFIX) {
    if (lower.startsWith(prefix)) {
      return fields;
    }
  }
  return {};
}

export class OpenAiHttpError extends Error {
  readonly status: number;
  readonly details: string;
  readonly retryAfterSeconds: number | null;

  constructor(status: number, bodyText: string, retryAfterHeader?: string | null) {
    super(`OpenAI-compatible API error (${status}): ${bodyText.slice(0, 300)}`);
    this.name = "OpenAiHttpError";
    this.status = status;
    this.details = bodyText;
    const parsed = retryAfterHeader ? Number(retryAfterHeader) : NaN;
    this.retryAfterSeconds = Number.isFinite(parsed) ? parsed : null;
  }
}

export function stripThinkingContent(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();
}

function stripJsonCodeFence(raw: string): string {
  const match = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```$/i.exec(raw.trim());
  return match?.[1] ? match[1].trim() : raw.trim();
}

function createThinkTagFilter(): {
  push: (chunk: string) => string;
  flush: () => string;
} {
  let inThink = false;
  let pending = "";
  const OPEN = "<think>";
  const CLOSE = "</think>";

  const tailPrefixLength = (text: string, tag: string): number => {
    const lower = text.toLowerCase();
    const maxCheck = Math.min(lower.length, tag.length - 1);
    for (let len = maxCheck; len >= 1; len--) {
      if (lower.endsWith(tag.slice(0, len))) {
        return len;
      }
    }
    return 0;
  };

  const push = (chunk: string): string => {
    let data = pending + chunk;
    pending = "";
    let out = "";

    while (data.length > 0) {
      if (inThink) {
        const closeIdx = data.toLowerCase().indexOf(CLOSE);
        if (closeIdx === -1) {
          const keep = tailPrefixLength(data, CLOSE);
          pending = keep > 0 ? data.slice(-keep) : "";
          break;
        }
        data = data.slice(closeIdx + CLOSE.length);
        inThink = false;
      } else {
        const openIdx = data.toLowerCase().indexOf(OPEN);
        if (openIdx === -1) {
          const keep = tailPrefixLength(data, OPEN);
          if (keep > 0) {
            out += data.slice(0, data.length - keep);
            pending = data.slice(-keep);
          } else {
            out += data;
          }
          break;
        }
        out += data.slice(0, openIdx);
        data = data.slice(openIdx + OPEN.length);
        inThink = true;
      }
    }

    return out;
  };

  const flush = (): string => {
    if (inThink || !pending) {
      pending = "";
      return "";
    }
    const rest = pending;
    pending = "";
    return rest;
  };

  return { push, flush };
}

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  reasoning_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
}

function extractUsage(raw: RawUsage | undefined): OpenAiUsage | undefined {
  if (!raw) {
    return undefined;
  }
  const reasoning = raw.completion_tokens_details?.reasoning_tokens ?? raw.reasoning_tokens;
  return {
    ...(typeof raw.prompt_tokens === "number" ? { promptTokens: raw.prompt_tokens } : {}),
    ...(typeof raw.completion_tokens === "number"
      ? { completionTokens: raw.completion_tokens }
      : {}),
    ...(typeof reasoning === "number" ? { reasoningTokens: reasoning } : {}),
  };
}

function buildRequestSignal(timeoutMs: number, external?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Timeout")), timeoutMs);
  const onAbort = () => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) {
      controller.abort(external.reason);
    } else {
      external.addEventListener("abort", onAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onAbort);
    },
  };
}

function getEndpointAndHeaders(path = "chat/completions"): { url: string; headers: Record<string, string> } {
  if (!env.OPENAI_API_KEY) {
    throw new AppError(503, "AI_UNAVAILABLE", "OpenAI-compatible API key is not configured.");
  }
  const base = env.OPENAI_BASE_URL.replace(/\/+$/, "");
  return {
    url: `${base}/${path}`,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
  };
}

async function postCompletions(
  body: Record<string, unknown>,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const { url, headers } = getEndpointAndHeaders();
  const { signal, cleanup } = buildRequestSignal(timeoutMs, externalSignal);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      throw new OpenAiHttpError(res.status, bodyText, res.headers.get("retry-after"));
    }
    return res;
  } finally {
    cleanup();
  }
}

export async function chatText(
  model: string,
  system: string,
  user: string,
  opts: OpenAiRequestOpts = {},
): Promise<ChatTextResult> {
  const messages = [
    ...(system.trim() ? [{ role: "system", content: system }] : []),
    { role: "user", content: user },
  ];
  const exec = async () => {
    const res = await postCompletions(
      {
        model,
        messages,
        temperature: opts.temperature ?? 0.2,
        ...getReasoningOffFields(model),
      },
      opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      opts.abortSignal,
    );
    return (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: RawUsage;
    };
  };

  const payload = opts.runCall ? await opts.runCall(exec) : await exec();
  const raw = payload.choices?.[0]?.message?.content ?? "";
  return {
    text: stripThinkingContent(raw),
    usage: extractUsage(payload.usage),
  };
}

/** One page image (base64 PNG) plus an instruction, for the vision fallback. Image goes in as a data URI. */
export async function chatVision(
  model: string,
  prompt: string,
  pngBase64: string,
  opts: OpenAiRequestOpts = {},
): Promise<ChatTextResult> {
  const exec = async () => {
    const res = await postCompletions(
      {
        model,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: `data:image/png;base64,${pngBase64}` } },
            ],
          },
        ],
        temperature: opts.temperature ?? 0,
        ...getReasoningOffFields(model),
      },
      opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      opts.abortSignal,
    );
    return (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: RawUsage;
    };
  };

  const payload = opts.runCall ? await opts.runCall(exec) : await exec();
  const raw = payload.choices?.[0]?.message?.content ?? "";
  return { text: stripThinkingContent(raw), usage: extractUsage(payload.usage) };
}

export async function chatJson<T>(
  model: string,
  system: string,
  user: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  opts: OpenAiRequestOpts = {},
): Promise<{ data: T | null; usages: OpenAiUsage[] }> {
  const messages = [
    ...(system.trim() ? [{ role: "system", content: system }] : []),
    { role: "user", content: user },
  ];
  const usages: OpenAiUsage[] = [];

  for (let attempt = 0; attempt < 2; attempt++) {
    const exec = async () => {
      const res = await postCompletions(
        {
          model,
          messages,
          temperature: opts.temperature ?? 0.2,
          response_format: { type: "json_object" },
          ...getReasoningOffFields(model),
        },
        opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        opts.abortSignal,
      );
      return (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
        usage?: RawUsage;
      };
    };

    const payload = opts.runCall ? await opts.runCall(exec) : await exec();
    const usage = extractUsage(payload.usage);
    if (usage) {
      usages.push(usage);
    }

    const cleaned = stripJsonCodeFence(
      stripThinkingContent(payload.choices?.[0]?.message?.content ?? ""),
    );
    if (!cleaned) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(cleaned);
      const validated = schema.safeParse(parsed);
      if (validated.success) {
        return { data: validated.data, usages };
      }
    } catch {
      // Retry once if model returned malformed JSON; propagate HTTP/quota errors above.
    }
  }

  return { data: null, usages };
}

export async function chatStream(
  model: string,
  system: string,
  history: ChatTurnInput[],
  user: string,
  onToken: (text: string) => void,
  signal?: AbortSignal,
  timeoutMs = STREAM_TIMEOUT_MS,
): Promise<{ text: string; usage?: OpenAiUsage }> {
  const messages = [
    ...(system.trim() ? [{ role: "system", content: system }] : []),
    ...history.slice(-4).map((turn) => ({
      role: turn.role === "USER" ? "user" : "assistant",
      content: turn.content,
    })),
    { role: "user", content: user },
  ];

  const { url, headers } = getEndpointAndHeaders();
  const { signal: combinedSignal, cleanup } = buildRequestSignal(timeoutMs, signal);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.2,
        stream: true,
        ...getReasoningOffFields(model),
      }),
      signal: combinedSignal,
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      throw new OpenAiHttpError(res.status, bodyText, res.headers.get("retry-after"));
    }
    if (!res.body) {
      throw new OpenAiHttpError(502, "Empty response stream from OpenAI-compatible provider.");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const filterThink = createThinkTagFilter();
    let buf = "";
    let fullText = "";
    let usage: OpenAiUsage | undefined;
    let doneStreaming = false;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("data:")) {
        return;
      }
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr) {
        return;
      }
      if (dataStr === "[DONE]") {
        doneStreaming = true;
        return;
      }
      let chunk: {
        choices?: Array<{ delta?: { content?: string | null } }>;
        usage?: RawUsage;
      };
      try {
        chunk = JSON.parse(dataStr) as typeof chunk;
      } catch {
        return;
      }
      const parsedUsage = extractUsage(chunk.usage);
      if (parsedUsage) {
        usage = parsedUsage;
      }
      const delta = chunk.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta.length > 0) {
        const clean = filterThink.push(delta);
        if (clean.length > 0) {
          fullText += clean;
          onToken(clean);
        }
      }
    };

    while (!doneStreaming) {
      if (signal?.aborted) {
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buf += decoder.decode(value, { stream: true });
      let newlineIdx: number;
      while ((newlineIdx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, newlineIdx);
        buf = buf.slice(newlineIdx + 1);
        handleLine(line);
        if (doneStreaming) {
          break;
        }
      }
    }
    if (!doneStreaming && buf.trim()) {
      handleLine(buf);
    }
    if (!signal?.aborted) {
      const tail = filterThink.flush();
      if (tail.length > 0) {
        fullText += tail;
        onToken(tail);
      }
    }
    if (doneStreaming || signal?.aborted) {
      await reader.cancel().catch(() => undefined);
    }

    return { text: fullText, usage };
  } finally {
    cleanup();
  }
}

export type EmbedInputType = "query" | "passage";

/** POST /embeddings (NIM accepts input_type; truncate END keeps an over-long chunk from failing the call). */
export async function embedTexts(
  model: string,
  texts: string[],
  inputType: EmbedInputType,
  opts: { dim: number; timeoutMs?: number; runCall?: OpenAiRequestOpts["runCall"] },
): Promise<number[][]> {
  const exec = async () => {
    const { url, headers } = getEndpointAndHeaders("embeddings");
    const { signal, cleanup } = buildRequestSignal(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          input: texts,
          input_type: inputType,
          encoding_format: "float",
          truncate: "END",
        }),
        signal,
      });
      if (!res.ok) {
        const bodyText = await res.text().catch(() => "");
        throw new OpenAiHttpError(res.status, bodyText, res.headers.get("retry-after"));
      }
      return (await res.json()) as { data?: Array<{ index?: number; embedding?: number[] }> };
    } finally {
      cleanup();
    }
  };

  const payload = opts.runCall ? await opts.runCall(exec) : await exec();
  const rows = [...(payload.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (rows.length !== texts.length) {
    throw new AppError(503, "EMBEDDING_FAILED", "Embedding count mismatch from AI provider.");
  }
  return rows.map((row) => {
    if (!row.embedding || row.embedding.length !== opts.dim) {
      throw new AppError(503, "EMBEDDING_FAILED", "Unexpected embedding dimension.");
    }
    return row.embedding;
  });
}
