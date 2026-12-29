import { ApiError } from "./api";
import type { SseFinalPayload, SseStatusPayload } from "./types";

interface StreamHandlers {
  onStream?: (payload: { streamId: string; seq: number }) => void;
  onStatus?: (payload: SseStatusPayload) => void;
  onToken: (text: string) => void;
  onFinal: (payload: SseFinalPayload) => void;
  onStopped?: (payload: { streamId: string }) => void;
  onError: (message: string) => void;
}

function dispatchSseBlock(block: string, handlers: StreamHandlers): boolean {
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
    return false;
  }

  const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
  if (eventName === "stream" && typeof parsed.streamId === "string") {
    handlers.onStream?.({
      streamId: parsed.streamId,
      seq: typeof parsed.seq === "number" ? parsed.seq : 0,
    });
    return false;
  }
  if (eventName === "status" && typeof parsed.text === "string") {
    handlers.onStatus?.(parsed as unknown as SseStatusPayload);
    return false;
  }
  if (eventName === "token" && typeof parsed.text === "string") {
    handlers.onToken(parsed.text);
    return false;
  }
  if (eventName === "final") {
    handlers.onFinal(parsed as unknown as SseFinalPayload);
    return true;
  }
  if (eventName === "stopped") {
    handlers.onStopped?.({
      streamId: typeof parsed.streamId === "string" ? parsed.streamId : "",
    });
    return true;
  }
  if (eventName === "error") {
    const msg =
      typeof parsed.message === "string"
        ? parsed.message
        : "The AI service is temporarily unavailable. Please try again.";
    handlers.onError(msg);
    return true;
  }
  return false;
}

async function consumeSseResponse(res: Response, handlers: StreamHandlers): Promise<boolean> {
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
  let terminal = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";

    for (const part of parts) {
      if (part.trim().length > 0 && dispatchSseBlock(part, handlers)) {
        terminal = true;
      }
    }
  }

  buffer += decoder.decode();
  if (buffer.trim().length > 0 && dispatchSseBlock(buffer, handlers)) {
    terminal = true;
  }
  return terminal;
}

/** Returns true when a terminal event arrived; false means the socket dropped early and may resume. */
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
  return consumeSseResponse(res, handlers);
}

/** Replays missed stages/tokens from exact offsets and follows until terminal. */
export async function resumeChatStream(
  conversationId: string,
  streamId: string,
  from: number,
  stageFrom: number,
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<boolean> {
  const query = new URLSearchParams({ from: String(from), stageFrom: String(stageFrom) });
  const res = await fetch(`/api/conversations/${conversationId}/streams/${streamId}?${query}`, {
    method: "GET",
    credentials: "include",
    signal,
  });
  return consumeSseResponse(res, handlers);
}

export async function stopChatStream(conversationId: string, streamId: string): Promise<void> {
  await fetch(`/api/conversations/${conversationId}/streams/${streamId}/stop`, {
    method: "POST",
    credentials: "include",
  }).catch(() => undefined);
}
