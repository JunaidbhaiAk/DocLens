"use client";

import { ArrowDown, ArrowRight, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AssistantMessage } from "@/components/chat/AssistantMessage";
import { Button } from "@/components/ui/button";
import type { CitationDto, MessageDto } from "@/lib/types";

interface MessageListProps {
  messages: MessageDto[];
  streamingText: string | null;
  streamStatus: string | null;
  activeCitationId: string | null;
  inlinePreviewCitation?: CitationDto | null;
  inlinePreviewMessageId?: string | null;
  onSelectCitation: (citation: CitationDto) => void;
  onCloseInlinePreview?: () => void;
  onOpenPdf?: (citation: CitationDto) => void;
  suggestedQuestions: string[];
  onPickQuestion: (question: string) => void;
  onRetryQuestion?: (question: string) => void;
}

export function MessageList({
  messages,
  streamingText,
  streamStatus,
  activeCitationId,
  inlinePreviewCitation = null,
  inlinePreviewMessageId = null,
  onSelectCitation,
  onCloseInlinePreview,
  onOpenPdf,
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
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-12">
        <div className="w-full max-w-xl space-y-5">
          <h2 className="text-center text-base font-medium text-foreground">
            Ask about documents in scope
          </h2>

          {suggestedQuestions.length > 0 ? (
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              <div className="divide-y divide-border">
                {suggestedQuestions.slice(0, 4).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => onPickQuestion(q)}
                    className="group flex w-full items-center justify-between gap-4 px-3.5 py-2.5 text-left text-[13px] transition-colors duration-[120ms] hover:bg-accent"
                  >
                    <span className="truncate text-foreground">{q}</span>
                    <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-[120ms] group-hover:translate-x-0.5 group-hover:text-foreground" />
                  </button>
                ))}
              </div>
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
        <div className="mx-auto max-w-[660px] space-y-6">
          {messages.map((msg, idx) => {
            if (msg.role === "USER") {
              return (
                <div key={msg.id} className="pt-2 first:pt-0">
                  <p className="font-sans text-[15px] font-semibold leading-snug text-foreground whitespace-pre-wrap">
                    {msg.content}
                  </p>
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
                  inlinePreviewCitation={
                    inlinePreviewMessageId === msg.id ? inlinePreviewCitation : null
                  }
                  onCloseInlinePreview={onCloseInlinePreview}
                  onOpenPdf={onOpenPdf}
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
            <div className="space-y-2">
              {streamStatus ? (
                <p className="inline-flex items-center gap-1.5 font-sans text-xs text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" />
                  <span>{streamStatus}</span>
                </p>
              ) : null}
              {streamingText.length > 0 ? (
                <div className="font-serif text-[17px] leading-[1.7] text-foreground whitespace-pre-wrap">
                  {streamingText}
                  <span
                    aria-hidden="true"
                    className="animate-caret ml-0.5 inline-block h-4 w-1 align-middle bg-brand"
                  />
                </div>
              ) : null}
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
            variant="outline"
            onClick={jumpToBottom}
            className="pointer-events-auto h-7 rounded-full bg-background px-3 text-xs shadow-sm"
          >
            <ArrowDown className="size-3" />
            Bottom
          </Button>
        </div>
      ) : null}
    </div>
  );
}
