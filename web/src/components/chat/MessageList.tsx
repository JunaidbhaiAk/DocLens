"use client";

import { ArrowDown, ArrowRight, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AssistantMessage } from "@/components/chat/AssistantMessage";
import { Button } from "@/components/ui/button";
import type { CitationDto, MessageDto } from "@/lib/types";

interface MessageListProps {
  messages: MessageDto[];
  streamingText: string | null;
  streamStatus: string | null;
  activeCitationId: string | null;
  onSelectCitation: (citation: CitationDto) => void;
  suggestedQuestions: string[];
  onPickQuestion: (question: string) => void;
  onRetryQuestion?: (question: string) => void;
}

export function MessageList({
  messages,
  streamingText,
  streamStatus,
  activeCitationId,
  onSelectCitation,
  suggestedQuestions,
  onPickQuestion,
  onRetryQuestion,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const [showJumpButton, setShowJumpButton] = useState(false);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - (el.scrollTop + el.clientHeight);
    const isNear = distance < 72;
    nearBottomRef.current = isNear;
    setShowJumpButton(!isNear);
  }, []);

  useEffect(() => {
    if (nearBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages.length, streamingText, streamStatus]);

  const jumpToBottom = () => {
    nearBottomRef.current = true;
    setShowJumpButton(false);
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  };

  if (messages.length === 0 && streamingText === null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-12 text-center">
        <div className="mx-auto max-w-2xl space-y-6">
          <div className="space-y-2">
            <div className="mx-auto flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Sparkles className="size-5" />
            </div>
            <h2 className="text-xl font-semibold tracking-tight">Ask your documents</h2>
            <p className="text-sm text-muted-foreground">
              Every answer cites exact passages and page numbers from the documents in scope.
            </p>
          </div>

          {suggestedQuestions.length > 0 ? (
            <div className="grid gap-2.5 text-left sm:grid-cols-2">
              {suggestedQuestions.slice(0, 4).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => onPickQuestion(q)}
                  className="group flex items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 text-left text-xs font-medium transition-all hover:border-primary/40 hover:shadow-sm"
                >
                  <span className="line-clamp-2">{q}</span>
                  <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 py-6"
      >
        <div className="mx-auto max-w-3xl space-y-6">
          {messages.map((msg, idx) => {
            if (msg.role === "USER") {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[80%] rounded-2xl bg-primary px-4 py-2.5 text-sm leading-relaxed text-primary-foreground whitespace-pre-wrap">
                    {msg.content}
                  </div>
                </div>
              );
            }

            const prevUserMsg = [...messages.slice(0, idx)]
              .reverse()
              .find((m) => m.role === "USER");

            return (
              <div key={msg.id}>
                <AssistantMessage
                  message={msg}
                  activeCitationId={activeCitationId}
                  onSelectCitation={onSelectCitation}
                  onRetry={
                    prevUserMsg && onRetryQuestion
                      ? () => onRetryQuestion(prevUserMsg.content)
                      : undefined
                  }
                />
              </div>
            );
          })}

          {streamingText !== null ? (
            <div className="flex gap-3">
              <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Sparkles className="size-3.5 animate-pulse" />
              </div>
              <div className="min-w-0 flex-1 space-y-2 text-sm leading-relaxed">
                {streamStatus ? (
                  <p className="text-xs font-medium text-muted-foreground">{streamStatus}</p>
                ) : null}
                {streamingText.length > 0 ? (
                  <div className="whitespace-pre-wrap">
                    {streamingText}
                    <span
                      aria-hidden="true"
                      className="animate-caret ml-0.5 inline-block h-4 w-1.5 align-middle bg-primary"
                    />
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          <div ref={bottomRef} />
        </div>
      </div>

      {showJumpButton ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={jumpToBottom}
            className="pointer-events-auto rounded-full shadow-md"
          >
            <ArrowDown className="size-3.5" />
            Jump to bottom
          </Button>
        </div>
      ) : null}
    </div>
  );
}
