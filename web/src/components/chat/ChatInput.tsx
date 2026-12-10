"use client";

import { useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

interface ChatInputProps {
  disabled: boolean;
  onSend: (question: string) => Promise<void> | void;
}

export function ChatInput({ disabled, onSend }: ChatInputProps) {
  const [question, setQuestion] = useState("");

  function submitCurrent() {
    const trimmed = question.trim();
    if (!trimmed || disabled) {
      return;
    }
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
    <form onSubmit={handleSubmit} className="border-t bg-card p-3">
      <Label htmlFor="chat-question-input" className="sr-only">
        Ask a question
      </Label>
      <div className="flex items-end gap-2">
        <textarea
          id="chat-question-input"
          rows={2}
          maxLength={2000}
          value={question}
          disabled={disabled}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask a question (Enter to send, Shift+Enter for new line)..."
          className="min-h-[44px] flex-1 resize-none rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        />
        <Button type="submit" disabled={disabled || question.trim().length === 0}>
          {disabled ? "Streaming..." : "Send"}
        </Button>
      </div>
    </form>
  );
}
