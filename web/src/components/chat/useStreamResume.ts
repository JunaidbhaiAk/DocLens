import { useCallback, useEffect } from "react";
import type { StreamHandlers, StreamState } from "@/components/chat/useStreamState";
import { ApiError, apiGet } from "@/lib/api";
import { resumeChatStream } from "@/lib/stream";
import type { ActiveStreamDto } from "@/lib/types";

const RECONNECT_DELAYS_MS = [500, 1000, 2000] as const;

interface StreamResumeOptions {
  conversationId: string;
  stream: StreamState;
  setError: (message: string | null) => void;
  loadMessages: () => Promise<void>;
}

/** Retries a dropped answer stream from where it stopped. */
function useFollowStream({ conversationId, stream, setError, loadMessages }: StreamResumeOptions) {
  const { receivedCharsRef, receivedStagesRef, stopRequestedRef, unmountedRef, clearStreamState } =
    stream;

  return useCallback(
    async (
      streamId: string,
      controller: AbortController,
      handlers: StreamHandlers,
    ): Promise<boolean> => {
      const abandoned = () =>
        stopRequestedRef.current || unmountedRef.current || controller.signal.aborted;
      for (const delayMs of RECONNECT_DELAYS_MS) {
        if (abandoned()) return false;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (abandoned()) return false;
        try {
          const terminal = await resumeChatStream(
            conversationId,
            streamId,
            receivedCharsRef.current,
            receivedStagesRef.current,
            handlers,
            controller.signal,
          );
          if (terminal) {
            return true;
          }
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") {
            return false;
          }
          if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
            clearStreamState();
            if (err.status === 404) {
              void loadMessages();
            }
            return false;
          }
        }
      }
      clearStreamState();
      setError("Lost connection to the answer stream. Refresh to check the saved answer.");
      void loadMessages();
      return false;
    },
    [
      clearStreamState,
      conversationId,
      loadMessages,
      receivedCharsRef,
      receivedStagesRef,
      setError,
      stopRequestedRef,
      unmountedRef,
    ],
  );
}

/** Loads the conversation, then re-attaches to an answer the server is still writing. */
export function useStreamResume(options: StreamResumeOptions) {
  const { conversationId, stream, loadMessages } = options;
  const followWithReconnect = useFollowStream(options);
  const {
    abortControllerRef,
    activeStreamIdRef,
    receivedCharsRef,
    receivedStagesRef,
    stopRequestedRef,
    unmountedRef,
    setStreamingText,
    setStreamSteps,
    buildStreamHandlers,
  } = stream;

  useEffect(() => {
    unmountedRef.current = false;
    let cancelled = false;

    async function attach(streamId: string) {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      activeStreamIdRef.current = streamId;
      receivedCharsRef.current = 0;
      receivedStagesRef.current = 0;
      stopRequestedRef.current = false;
      setStreamingText("");
      setStreamSteps([]);
      const handlers = buildStreamHandlers();
      try {
        const terminal = await resumeChatStream(
          conversationId,
          streamId,
          0,
          0,
          handlers,
          controller.signal,
        );
        if (!terminal) {
          await followWithReconnect(streamId, controller, handlers);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        await followWithReconnect(streamId, controller, handlers);
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    }

    void (async () => {
      await loadMessages();
      if (cancelled) return;
      try {
        const active = await apiGet<{ stream: ActiveStreamDto | null }>(
          `/conversations/${conversationId}/streams/active`,
        );
        if (cancelled || !active.stream || abortControllerRef.current) return;
        await attach(active.stream.streamId);
      } catch {
        // Active-stream lookup is additive; messages already loaded.
      }
    })();
    return () => {
      cancelled = true;
      unmountedRef.current = true;
      // Navigating away or reloading must not cancel the server-side answer (TECH-10).
      abortControllerRef.current?.abort();
    };
  }, [
    abortControllerRef,
    activeStreamIdRef,
    buildStreamHandlers,
    conversationId,
    followWithReconnect,
    loadMessages,
    receivedCharsRef,
    receivedStagesRef,
    setStreamSteps,
    setStreamingText,
    stopRequestedRef,
    unmountedRef,
  ]);

  return followWithReconnect;
}
