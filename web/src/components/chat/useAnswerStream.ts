import { useCallback } from "react";
import { toast } from "sonner";
import { useStreamResume } from "@/components/chat/useStreamResume";
import { useStreamState, type StreamStateOptions } from "@/components/chat/useStreamState";
import { ApiError } from "@/lib/api";
import { stopChatStream, streamChatQuestion } from "@/lib/stream";
import type { MessageDto } from "@/lib/types";

type AnswerStreamOptions = StreamStateOptions & { conversationId: string };

function toPendingUserMessage(question: string): MessageDto {
  return {
    id: `temp-${Date.now()}`,
    role: "USER",
    content: question,
    status: "COMPLETE",
    notice: null,
    verification: null,
    coverage: null,
    listHint: false,
    reaskedFromMessageId: null,
    outdatedInfo: null,
    createdAt: new Date().toISOString(),
    citations: [],
  };
}

export function useAnswerStream(options: AnswerStreamOptions) {
  const { conversationId, setMessages, setError, loadMessages } = options;
  const stream = useStreamState(options);
  const followWithReconnect = useStreamResume({ conversationId, stream, setError, loadMessages });
  const {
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
  } = stream;

  const sendQuestion = useCallback(
    async (question: string, reaskMessageId?: string, findAll = false) => {
      setError(null);
      stopRequestedRef.current = false;
      activeStreamIdRef.current = null;
      receivedCharsRef.current = 0;
      receivedStagesRef.current = 0;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const tempUserMsg = toPendingUserMessage(question);
      setMessages((prev) => [...prev, tempUserMsg]);
      setStreamingText("");
      setStreamSteps([]);

      const handlers = buildStreamHandlers(reaskMessageId);
      try {
        const terminal = await streamChatQuestion(
          conversationId,
          question,
          handlers,
          controller.signal,
          reaskMessageId,
          findAll,
        );
        if (!terminal && activeStreamIdRef.current) {
          await followWithReconnect(activeStreamIdRef.current, controller, handlers);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          clearStreamState();
          return;
        }
        if (
          activeStreamIdRef.current &&
          !(err instanceof ApiError) &&
          !stopRequestedRef.current &&
          !unmountedRef.current
        ) {
          await followWithReconnect(activeStreamIdRef.current, controller, handlers);
          return;
        }
        clearStreamState();
        setError(err instanceof ApiError ? err.message : "Failed to send message.");
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [
      abortControllerRef,
      activeStreamIdRef,
      buildStreamHandlers,
      clearStreamState,
      conversationId,
      followWithReconnect,
      receivedCharsRef,
      receivedStagesRef,
      setError,
      setMessages,
      setStreamSteps,
      setStreamingText,
      stopRequestedRef,
      unmountedRef,
    ],
  );

  async function handleStop() {
    if (stopping) return;
    stopRequestedRef.current = true;
    setStopping(true);
    const streamId = activeStreamIdRef.current;
    abortControllerRef.current?.abort();
    if (streamId) {
      await stopChatStream(conversationId, streamId);
    }
    clearStreamState();
    toast.info("Generation stopped");
  }

  return { streamingText, streamSteps, stopping, sendQuestion, handleStop };
}
