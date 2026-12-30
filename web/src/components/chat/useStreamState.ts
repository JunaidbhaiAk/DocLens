import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { CitationDto, MessageDto, SseFinalPayload, SseStatusPayload } from "@/lib/types";

export interface StreamStateOptions {
  setMessages: Dispatch<SetStateAction<MessageDto[]>>;
  setError: (message: string | null) => void;
  loadMessages: () => Promise<void>;
  refreshTree: () => unknown;
  onCitation: (citation: CitationDto) => void;
}

function toAssistantMessage(payload: SseFinalPayload): MessageDto {
  return {
    id: payload.messageId,
    role: "ASSISTANT",
    content: payload.content,
    status: payload.status,
    notice: payload.notice ?? null,
    verification: payload.verification ?? null,
    coverage: payload.coverage ?? null,
    listHint: payload.listHint ?? false,
    reaskedFromMessageId: payload.reaskedFromMessageId ?? null,
    outdatedInfo: payload.outdatedInfo ?? null,
    createdAt: new Date().toISOString(),
    citations: payload.citations,
  };
}

/** Everything known about the answer currently streaming, and how stream events change it. */
export function useStreamState(options: StreamStateOptions) {
  const { setMessages, setError, loadMessages, refreshTree, onCitation } = options;
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeStreamIdRef = useRef<string | null>(null);
  const receivedCharsRef = useRef(0);
  const receivedStagesRef = useRef(0);
  const stopRequestedRef = useRef(false);
  const unmountedRef = useRef(false);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [streamSteps, setStreamSteps] = useState<SseStatusPayload[]>([]);
  const [stopping, setStopping] = useState(false);

  const clearStreamState = useCallback(() => {
    activeStreamIdRef.current = null;
    receivedCharsRef.current = 0;
    receivedStagesRef.current = 0;
    setStreamingText(null);
    setStreamSteps([]);
    setStopping(false);
  }, []);

  const buildStreamHandlers = useCallback(
    (reaskMessageId?: string) => ({
      onStream: (payload: { streamId: string; seq: number }) => {
        activeStreamIdRef.current = payload.streamId;
      },
      onStatus: (payload: SseStatusPayload) => {
        receivedStagesRef.current += 1;
        setStreamSteps((prev) => [...prev, payload]);
      },
      onToken: (text: string) => {
        receivedCharsRef.current += text.length;
        setStreamingText((prev) => `${prev ?? ""}${text}`);
      },
      onFinal: (payload: SseFinalPayload) => {
        clearStreamState();
        setMessages((prev) => [...prev, toAssistantMessage(payload)]);
        if (payload.citations[0]) {
          onCitation(payload.citations[0]);
        }
        if (reaskMessageId) {
          void loadMessages();
        }
        void refreshTree();
      },
      onStopped: () => {
        clearStreamState();
      },
      onError: (msg: string) => {
        clearStreamState();
        setError(msg);
        void loadMessages();
      },
    }),
    [clearStreamState, loadMessages, onCitation, refreshTree, setError, setMessages],
  );

  return {
    abortControllerRef,
    activeStreamIdRef,
    receivedCharsRef,
    receivedStagesRef,
    stopRequestedRef,
    unmountedRef,
    streamingText,
    setStreamingText,
    streamSteps,
    setStreamSteps,
    stopping,
    setStopping,
    clearStreamState,
    buildStreamHandlers,
  };
}

export type StreamState = ReturnType<typeof useStreamState>;
export type StreamHandlers = ReturnType<StreamState["buildStreamHandlers"]>;
