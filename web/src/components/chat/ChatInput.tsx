"use client";

import { ArrowUp, Square } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

interface ChatInputProps {
  streaming: boolean;
  onSend: (question: string) => Promise<void> | void;
  onStop?: () => void;
}

export function ChatInput({ streaming, onSend, onStop }: ChatInputProps) {
  const [question, setQuestion] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 148)}px`;
  }, [question]);

  function submitCurrent() {
    const trimmed = question.trim();
    if (!trimmed || streaming) return;
    setQuestion("");
    void onSend(trimmed);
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
        className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border bg-card p-2 shadow-sm focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/15"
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
          placeholder="Ask a question about these documents… (Shift+Enter for new line)"
          className="min-h-[40px] flex-1 resize-none border-0 bg-transparent px-2.5 py-2 text-sm shadow-none focus-visible:ring-0"
        />
        {streaming ? (
          <Button
            type="button"
            size="icon"
            variant="destructive"
            aria-label="Stop generating"
            onClick={onStop}
            className="size-9 shrink-0 rounded-xl"
          >
            <Square className="size-3.5 fill-current" />
          </Button>
        ) : (
          <Button
            type="submit"
            size="icon"
            disabled={question.trim().length === 0}
            aria-label="Send message"
            className="size-9 shrink-0 rounded-xl"
          >
            <ArrowRightIcon />
          </Button>
        )}
      </form>
    </div>
  );
}

function ArrowRightIcon() {
  return <ArrowUp className="size-4" />;
}
