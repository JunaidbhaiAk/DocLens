"use client";

import { AlertTriangle, Check, ChevronDown, Copy } from "lucide-react";
import { useState } from "react";
import { formatVerificationLabel, textLinkClass, uniqueByPage } from "@/components/chat/answerText";
import { formatDisplayName } from "@/lib/format";
import type { CitationDto, MessageDto } from "@/lib/types";

interface AnswerFooterProps {
  message: MessageDto;
  copyText: string;
  onSelectCitation: (citation: CitationDto) => void;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  canCompare: boolean;
  compareOpen: boolean;
  onToggleCompare: () => void;
}

/** One quiet line of plain-text metadata instead of pills. */
export function AnswerFooter({
  message,
  copyText,
  onSelectCitation,
  detailsOpen,
  onToggleDetails,
  canCompare,
  compareOpen,
  onToggleCompare,
}: AnswerFooterProps) {
  const [copied, setCopied] = useState(false);
  const verification = message.verification;
  const hasVerification = Boolean(verification && verification.totalNumbers > 0);
  const hasFlags = Boolean(
    verification && (verification.unverifiedCount > 0 || verification.badCalculations > 0),
  );
  const badgeText = verification ? formatVerificationLabel(verification) : "";
  const footerSources = uniqueByPage(message.citations);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 font-sans text-xs text-muted-foreground">
      {footerSources.length > 0 ? (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2">
          <span>Source</span>
          {footerSources.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelectCitation(c)}
              className="max-w-[220px] truncate text-foreground/80 underline decoration-border underline-offset-2 hover:text-foreground hover:decoration-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {formatDisplayName(c.documentTitle ?? "Document")}
              {c.pageStart !== null ? `, p.${c.pageStart}` : ""}
            </button>
          ))}
        </span>
      ) : null}

      {hasVerification && !hasFlags ? (
        <span className="inline-flex items-center gap-1 text-verified">
          <Check className="size-3 shrink-0" aria-hidden="true" />
          {badgeText}
        </span>
      ) : null}

      {hasVerification && hasFlags ? (
        <button
          type="button"
          aria-expanded={detailsOpen}
          onClick={onToggleDetails}
          className="inline-flex items-center gap-1 font-medium text-warn hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
          {badgeText}
          <ChevronDown
            className={`size-3 shrink-0 transition-transform duration-[120ms] ${detailsOpen ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </button>
      ) : null}

      {canCompare ? (
        <button type="button" onClick={onToggleCompare} className={textLinkClass}>
          {compareOpen ? "Hide comparison" : "Compare with earlier answer"}
        </button>
      ) : null}

      <button type="button" onClick={() => void handleCopy()} className={`ml-auto ${textLinkClass}`}>
        {copied ? <Check className="size-3" aria-hidden="true" /> : <Copy className="size-3" aria-hidden="true" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
