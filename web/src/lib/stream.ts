import { ApiError } from "./api";
import type { SseFinalPayload, SseStatusPayload } from "./types";

interface StreamHandlers {
  onStatus?: (payload: SseStatusPayload) => void;
  onToken: (text: string) => void;
  onFinal: (payload: SseFinalPayload) => void;
  onError: (message: string) => void;
}

function dispatchSseBlock(block: string, handlers: StreamHandlers): void {
  let eventName = "message";
  const dataLines: string[] = [];

  for (const rawLine of block.split(/\r?\n/)) {
    if (rawLine.startsWith("event:")) {
      eventName = rawLine.slice(6).trim();
    } else if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).trim());
    }
  }

  if (dataLines.length === 0) {
    return;
  }

  const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
  if (eventName === "status" && typeof parsed.text === "string") {
    handlers.onStatus?.(parsed as unknown as SseStatusPayload);
  } else if (eventName === "token" && typeof parsed.text === "string") {
    handlers.onToken(parsed.text);
  } else if (eventName === "final") {
    handlers.onFinal(parsed as unknown as SseFinalPayload);
  } else if (eventName === "error") {
    const msg =
      typeof parsed.message === "string"
        ? parsed.message
        : "The AI service is temporarily unavailable. Please try again.";
    handlers.onError(msg);
  }
}

export async function streamChatQuestion(
  conversationId: string,
  question: string,
  handlers: StreamHandlers,
  signal?: AbortSignal,
  reaskMessageId?: string,
  findAll = false,
): Promise<boolean> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question,
      ...(reaskMessageId ? { reaskMessageId } : {}),
      ...(findAll ? { findAll: true } : {}),
    }),
    credentials: "include",
    signal,
  });

  if (res.status === 401 && typeof window !== "undefined") {
    window.location.assign("/login");
    throw new ApiError(401, "UNAUTHORIZED", "Session expired.");
  }

  if (!res.ok) {
    let message = "Failed to send message.";
    let code = "REQUEST_FAILED";
    try {
      const json = (await res.json()) as { error?: { code?: string; message?: string } };
      if (json.error?.message) {
        message = json.error.message;
      }
      if (json.error?.code) {
        code = json.error.code;
      }
    } catch {
      // Ignore parse failure
    }
    throw new ApiError(res.status, code, message);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error("Missing response stream");
  }

  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";

    for (const part of parts) {
      if (part.trim().length > 0) {
        dispatchSseBlock(part, handlers);
      }
    }
  }

  buffer += decoder.decode();
  if (buffer.trim().length > 0) {
    dispatchSseBlock(buffer, handlers);
  }
  return true;
}
