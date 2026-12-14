"use client";

import { AlertTriangle, Check, GitCompareArrows, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { formatDisplayName } from "@/lib/format";
import type { MessageDto, OutdatedInfoDto } from "@/lib/types";

export function OutdatedBanner({
  info,
  busy,
  onReask,
}: {
  info: OutdatedInfoDto;
  busy?: boolean;
  onReask?: () => void;
}) {
  if (info.reaskedVersionNumber !== null) {
    return (
      <div className="flex items-center gap-2 rounded-[10px] border border-border bg-muted/50 px-3.5 py-2 text-xs text-muted-foreground">
        <Check className="size-3.5 shrink-0 text-verified" aria-hidden="true" />
        <span>Re-asked below on version {info.reaskedVersionNumber}.</span>
      </div>
    );
  }

  const isMultiPartial =
    info.totalCitedDocs > 1 &&
    info.outdatedDocTitles.length > 0 &&
    info.outdatedDocTitles.length < info.totalCitedDocs;

  const copy = isMultiPartial
    ? `Based on an older version of ${formatDisplayName(info.outdatedDocTitles[0] ?? "Document")}.`
    : info.strength === "changed"
      ? `This answer used version ${info.oldVersionNumber}. The passage it relied on changed in version ${info.newVersionNumber}.`
      : `This answer used version ${info.oldVersionNumber}. The passage it relied on is the same in version ${info.newVersionNumber}.`;

  const isWarn = info.strength === "changed";

  return (
    <div
      className={
        isWarn
          ? "flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-warn/40 bg-warn-soft/70 px-3.5 py-2.5 text-xs text-foreground"
          : "flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-border bg-card px-3.5 py-2.5 text-xs text-muted-foreground"
      }
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {isWarn ? (
          <AlertTriangle className="size-3.5 shrink-0 text-warn" aria-hidden="true" />
        ) : null}
        <span>{copy}</span>
      </span>
      {onReask ? (
        <Button
          type="button"
          size="xs"
          variant={isWarn ? "outline" : "ghost"}
          disabled={busy}
          onClick={onReask}
          className="shrink-0"
        >
          <RotateCw className={`size-3 ${busy ? "animate-spin" : ""}`} />
          Re-ask on version {info.newVersionNumber}
        </Button>
      ) : null}
    </div>
  );
}

function stripCitations(text: string): string {
  return text.replace(/\[\d+\]/g, "").replace(/\s+/g, " ").trim();
}

function extractNumericSet(text: string): Set<string> {
  const clean = stripCitations(text);
  const matches = clean.match(/\d(?:[\d.,]*\d)?/g) ?? [];
  return new Set(matches.map((m) => m.replace(/,/g, "")));
}

function highlightChangedNumbers(text: string, otherNumbers: Set<string>): ReactNode {
  const clean = stripCitations(text);
  const tokenRegex = /(\d(?:[\d.,]*\d)?)/g;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(clean)) !== null) {
    if (match.index > lastIndex) {
      parts.push(clean.slice(lastIndex, match.index));
    }
    const raw = match[0];
    const normalized = raw.replace(/,/g, "");
    if (!otherNumbers.has(normalized)) {
      parts.push(
        <mark
          key={`diff-${keyIdx++}`}
          className="rounded-[3px] bg-highlight px-1 py-0.5 font-sans font-semibold text-foreground"
        >
          {raw}
        </mark>,
      );
    } else {
      parts.push(raw);
    }
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < clean.length) {
    parts.push(clean.slice(lastIndex));
  }
  return parts;
}

export function AnswerComparePanel({
  earlier,
  newer,
  olderVersion,
  newerVersion,
}: {
  earlier: MessageDto;
  newer: MessageDto;
  olderVersion: number | null;
  newerVersion: number | null;
}) {
  const oldNums = extractNumericSet(earlier.content);
  const newNums = extractNumericSet(newer.content);

  return (
    <div className="space-y-3 rounded-[14px] border border-border bg-muted/40 p-3.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        <GitCompareArrows className="size-3.5" aria-hidden="true" />
        <span>Comparison</span>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1.5 rounded-[10px] border border-border bg-card p-3">
          <p className="text-xs font-semibold text-muted-foreground">
            Earlier answer{olderVersion ? ` (v${olderVersion})` : ""}
          </p>
          <p className="font-serif text-sm leading-relaxed text-foreground">
            {highlightChangedNumbers(earlier.content, newNums)}
          </p>
        </div>
        <div className="space-y-1.5 rounded-[10px] border border-border border-l-[3px] border-l-brand bg-sheet p-3">
          <p className="text-xs font-semibold text-muted-foreground">
            New answer{newerVersion ? ` (v${newerVersion})` : ""}
          </p>
          <p className="font-serif text-sm leading-relaxed text-foreground">
            {highlightChangedNumbers(newer.content, oldNums)}
          </p>
        </div>
      </div>
    </div>
  );
}
