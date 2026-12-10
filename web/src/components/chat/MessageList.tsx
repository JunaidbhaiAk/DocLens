"use client";

import { useEffect, useRef } from "react";
import { AssistantMessage } from "@/components/chat/AssistantMessage";
import type { CitationDto, MessageDto } from "@/lib/types";

interface MessageListProps {
  messages: MessageDto[];
  streamingText: string | null;
  activeCitationId: string | null;
  onSelectCitation: (citation: CitationDto) => void;
  suggestedQuestions: string[];
  onPickQuestion: (question: string) => void;
}

export function MessageList({
  messages,
  streamingText,
  activeCitationId,
  onSelectCitation,
  suggestedQuestions,
  onPickQuestion,
}: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, streamingText]);

  if (messages.length === 0 && streamingText === null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-12 text-center">
        <div>
          <h2 className="text-lg font-medium">Ask a question about your documents</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Answers cite passages from the current version of your documents.
          </p>
        </div>
        {suggestedQuestions.length > 0 ? (
          <div className="flex max-w-xl flex-wrap justify-center gap-2">
            {suggestedQuestions.slice(0, 5).map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => onPickQuestion(q)}
                className="rounded-md border bg-card px-3 py-1.5 text-left text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {q}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
      {messages.map((msg) =>
        msg.role === "USER" ? (
          <div key={msg.id} className="flex justify-end">
            <div className="max-w-[80%] rounded-lg bg-primary px-4 py-2.5 text-sm text-primary-foreground whitespace-pre-wrap">
              {msg.content}
            </div>
          </div>
        ) : (
          <div key={msg.id} className="max-w-[92%]">
            <AssistantMessage
              message={msg}
              activeCitationId={activeCitationId}
              onSelectCitation={onSelectCitation}
            />
          </div>
        ),
      )}

      {streamingText !== null ? (
        <div className="max-w-[92%] rounded-lg border bg-card px-4 py-3 text-sm whitespace-pre-wrap">
          {streamingText.length > 0 ? (
            streamingText
          ) : (
            <span className="text-muted-foreground">Searching documents...</span>
          )}
        </div>
      ) : null}
      <div ref={bottomRef} />
    </div>
  );
}
