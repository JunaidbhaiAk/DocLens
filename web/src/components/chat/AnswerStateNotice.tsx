import { AlertCircle, RotateCcw } from "lucide-react";
import { textLinkClass } from "@/components/chat/answerText";
import { CoverageReceipt, ListHint } from "@/components/chat/FindAllNotes";
import type { MessageDto } from "@/lib/types";

interface AnswerStateNoticeProps {
  message: MessageDto;
  reasking: boolean;
  onRetry?: () => void;
  onFindAll?: () => void;
}

/** Quiet, text-first states: no cards or badges, just the reply and a muted hint. */
export function AnswerStateNotice({ message, reasking, onRetry, onFindAll }: AnswerStateNoticeProps) {
  if (message.status === "REDACTED") {
    return <p className="text-[15px] italic text-muted-foreground">{message.content}</p>;
  }

  if (message.status === "ERROR") {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px] text-destructive">
        <span className="inline-flex items-center gap-1.5">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          {message.content}
        </span>
        {onRetry ? (
          <button type="button" onClick={onRetry} className={textLinkClass}>
            <RotateCcw className="size-3.5" aria-hidden="true" />
            Retry
          </button>
        ) : null}
      </p>
    );
  }

  if (message.status === "NOT_FOUND") {
    return (
      <div className="space-y-1">
        <p className="font-serif text-[17px] leading-[1.7] text-foreground">{message.content}</p>
        <p className="text-xs text-muted-foreground">
          Try widening the scope or checking another folder.
        </p>
        {message.coverage ? <CoverageReceipt coverage={message.coverage} /> : null}
        {message.listHint && onFindAll ? (
          <ListHint onFindAll={onFindAll} disabled={reasking} />
        ) : null}
      </div>
    );
  }

  return null;
}
