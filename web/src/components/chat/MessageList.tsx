"use client";

import { ArrowDown, ArrowRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AssistantMessage } from "@/components/chat/AssistantMessage";
import { ChatSteps } from "@/components/chat/ChatSteps";
import { Button } from "@/components/ui/button";
import type { CitationDto, MessageDto, SseStatusPayload } from "@/lib/types";

interface MessageListProps {
  messages: MessageDto[];
  streamingText: string | null;
  streamSteps: SseStatusPayload[];
  activeCitationId: string | null;
  inlinePreviewCitation?: CitationDto | null;
  inlinePreviewMessageId?: string | null;
  onSelectCitation: (citation: CitationDto) => void;
  onCloseInlinePreview?: () => void;
  onOpenPdf?: (citation: CitationDto) => void;
  onReask?: (reaskMessageId: string, question: string) => void;
  onFindAll?: (question: string) => void;
  suggestedQuestions: string[];
  onPickQuestion: (question: string) => void;
  onRetryQuestion?: (question: string) => void;
}

interface RenderTurn {
  userMsg: MessageDto | null;
  assistantMsg: MessageDto | null;
}

export function MessageList({
  messages,
  streamingText,
  streamSteps,
  activeCitationId,
  inlinePreviewCitation = null,
  inlinePreviewMessageId = null,
  onSelectCitation,
  onCloseInlinePreview,
  onOpenPdf,
  onReask,
  onFindAll,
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
  }, [messages.length, streamingText, streamSteps]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash;
    if (hash.startsWith("#msg-")) {
      const el = document.getElementById(hash.slice(1));
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }, [messages.length]);

  const messagesById = useMemo(() => {
    const map = new Map<string, MessageDto>();
    for (const m of messages) {
      map.set(m.id, m);
    }
    return map;
  }, [messages]);

  // Pair USER + ASSISTANT turns and pull re-asked turns directly below their original answer (FR6.2)
  const orderedTurns = useMemo(() => {
    const rawTurns: RenderTurn[] = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]!;
      if (m.role === "USER") {
        const next = messages[i + 1];
        if (next && next.role === "ASSISTANT") {
          rawTurns.push({ userMsg: m, assistantMsg: next });
          i += 1;
        } else {
          rawTurns.push({ userMsg: m, assistantMsg: null });
        }
      } else {
        rawTurns.push({ userMsg: null, assistantMsg: m });
      }
    }

    const reaskChildrenByParent = new Map<string, RenderTurn[]>();
    const mainTurns: RenderTurn[] = [];
    for (const turn of rawTurns) {
      const parentId = turn.assistantMsg?.reaskedFromMessageId;
      if (parentId && messagesById.has(parentId)) {
        const list = reaskChildrenByParent.get(parentId) ?? [];
        list.push(turn);
        reaskChildrenByParent.set(parentId, list);
      } else {
        mainTurns.push(turn);
      }
    }

    const flattened: Array<RenderTurn & { isReask?: boolean }> = [];
    const appendWithChildren = (turn: RenderTurn, isReask = false) => {
      flattened.push({ ...turn, isReask });
      if (turn.assistantMsg) {
        const children = reaskChildrenByParent.get(turn.assistantMsg.id) ?? [];
        for (const child of children) {
          appendWithChildren(child, true);
        }
      }
    };
    for (const turn of mainTurns) {
      appendWithChildren(turn);
    }
    return flattened;
  }, [messages, messagesById]);

  // The "Search every passage" hint stays on the newest answer only, so older list answers stay quiet.
  const latestAssistantId = useMemo(
    () => [...messages].reverse().find((m) => m.role === "ASSISTANT")?.id ?? null,
    [messages],
  );

  const jumpToBottom = () => {
    nearBottomRef.current = true;
    setShowJumpButton(false);
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  };

  if (messages.length === 0 && streamingText === null) {
    return (
      <div className="studio-view flex flex-1 flex-col items-center justify-center px-4 py-12">
        <div className="w-full max-w-xl space-y-5">
          <div className="space-y-1.5 text-center">
            <h2 className="font-serif text-[26px] font-medium tracking-[-0.02em] text-foreground">
              Ask about documents in scope
            </h2>
            <p className="text-[13px] text-muted-foreground">
              Every answer cites exact passages from live versions only.
            </p>
          </div>

          {suggestedQuestions.length > 0 ? (
            <div className="space-y-2">
              {suggestedQuestions.slice(0, 4).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => onPickQuestion(q)}
                  className="studio-card group flex w-full items-center justify-between gap-4 rounded-[12px] border border-border bg-card px-4 py-3 text-left text-[13.5px] font-medium hover:bg-highlight/30"
                >
                  <span className="truncate text-foreground">{q}</span>
                  <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-brand-strong" />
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
        <div className="mx-auto max-w-[700px]">
          {orderedTurns.map((turn, idx) => {
            const u = turn.userMsg;
            const a = turn.assistantMsg;
            const key = a?.id ?? u?.id ?? `turn-${idx}`;
            const earlierMsg = a?.reaskedFromMessageId
              ? (messagesById.get(a.reaskedFromMessageId) ?? null)
              : null;

            // Spacing alone separates turns (each starts with the question bubble); an updated
            // answer sits directly under the one it replaces.
            return (
              <div
                key={key}
                className={turn.isReask ? "mt-6 space-y-2" : "mt-10 space-y-4 first:mt-0"}
              >
                {u && !turn.isReask ? (
                  <div className="flex justify-end">
                    <p className="max-w-[85%] whitespace-pre-wrap rounded-[16px] rounded-br-[6px] border border-border bg-secondary px-4 py-2.5 font-sans text-[15px] leading-relaxed text-foreground">
                      <span className="sr-only">You asked: </span>
                      {u.content}
                    </p>
                  </div>
                ) : null}

                {a ? (
                  <div id={`msg-${a.id}`}>
                    <AssistantMessage
                      message={a}
                      earlierMessage={earlierMsg}
                      activeCitationId={activeCitationId}
                      onSelectCitation={onSelectCitation}
                      inlinePreviewCitation={
                        inlinePreviewMessageId === a.id ? inlinePreviewCitation : null
                      }
                      onCloseInlinePreview={onCloseInlinePreview}
                      onOpenPdf={onOpenPdf}
                      reasking={streamingText !== null}
                      onReask={
                        u && onReask ? () => onReask(a.id, u.content) : undefined
                      }
                      onRetry={
                        u && onRetryQuestion ? () => onRetryQuestion(u.content) : undefined
                      }
                      onFindAll={
                        u && onFindAll && a.id === latestAssistantId
                          ? () => onFindAll(u.content)
                          : undefined
                      }
                    />
                  </div>
                ) : null}
              </div>
            );
          })}

          {streamingText !== null ? (
            <div className="studio-view mt-4 space-y-2">
              <ChatSteps steps={streamSteps} />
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
