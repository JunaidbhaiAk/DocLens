"use client";

import { ArrowUp, ListChecks, Square } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface ChatInputProps {
  streaming: boolean;
  stopping?: boolean;
  onSend: (question: string, findAll: boolean) => Promise<void> | void;
  onStop?: () => void;
  scopeSlot?: ReactNode;
}

export function ChatInput({ streaming, stopping = false, onSend, onStop, scopeSlot }: ChatInputProps) {
  const [question, setQuestion] = useState("");
  // Applies to one question only: it switches off again after each send (F3).
  const [findAll, setFindAll] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, [question]);

  function submitCurrent() {
    const trimmed = question.trim();
    if (!trimmed || streaming) return;
    setQuestion("");
    setFindAll(false);
    void onSend(trimmed, findAll);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitCurrent();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitCurrent();
    }
  }

  return (
    <div className="bg-background px-4 pb-4 pt-2">
      <form
        onSubmit={handleSubmit}
        className="mx-auto flex max-w-[700px] flex-col gap-2 rounded-[16px] border border-border-strong bg-card p-3 shadow-sheet transition-all duration-150 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15"
      >
        <Label htmlFor="chat-question-input" className="sr-only">
          Ask a question
        </Label>
        <Textarea
          ref={textareaRef}
          id="chat-question-input"
          rows={1}
          maxLength={2000}
          value={question}
          disabled={streaming}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask a question about your documents…"
          className="min-h-[38px] w-full resize-none border-0 bg-transparent px-1.5 py-1 text-sm shadow-none focus-visible:border-transparent focus-visible:ring-0"
        />
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="flex min-w-0 items-center gap-2">
            {scopeSlot}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-pressed={findAll}
                  disabled={streaming}
                  onClick={() => setFindAll((on) => !on)}
                  className={cn(
                    "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] border px-2.5 font-sans text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                    findAll
                      ? "border-brand bg-accent font-medium text-foreground"
                      : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <ListChecks className="size-3.5" aria-hidden="true" />
                  Find all
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-[260px]">
                Read every passage in this chat&apos;s documents instead of the best matches. Slower.
              </TooltipContent>
            </Tooltip>
          </div>
          {streaming ? (
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={stopping}
              aria-label="Stop generating"
              onClick={onStop}
              className="size-8 shrink-0 rounded-[10px]"
            >
              <Square className="size-3.5 fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              variant="brand"
              disabled={question.trim().length === 0}
              aria-label="Send question"
              className="size-8 shrink-0 rounded-[10px]"
            >
              <ArrowUp className="size-4" />
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
