"use client";

import { AlertTriangle, Check, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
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
      role="note"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-[12px] border px-3.5 py-2.5 text-xs leading-relaxed ${
        isWarn
          ? "border-warn/30 bg-warn-soft/55 text-warn"
          : "border-border bg-surface-subtle text-muted-foreground"
      }`}
    >
      <span className="inline-flex items-start gap-1.5">
        {isWarn ? (
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        ) : null}
        <span>{copy}</span>
      </span>
      {onReask ? (
        <button
          type="button"
          disabled={busy}
          onClick={onReask}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-card px-2.5 py-1 font-medium text-brand-strong shadow-pill transition-colors hover:bg-highlight/50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {busy ? <RotateCw className="size-3 animate-spin" aria-hidden="true" /> : null}
          Re-ask on v{info.newVersionNumber}
        </button>
      ) : null}
    </div>
  );
}

function stripCitations(text: string): string {
  return text.replace(/\s*\[\d+\]/g, "").replace(/\s+/g, " ").trim();
}

function extractNumericSet(text: string): Set<string> {
  const clean = stripCitations(text);
  const matches = clean.match(/\d(?:[\d.,]*\d)?/g) ?? [];
  return new Set(matches.map((m) => m.replace(/,/g, "")));
}

function highlightChangedNumbers(
  text: string,
  otherNumbers: Set<string>,
  markClass: string,
): ReactNode {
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
        <mark key={`diff-${keyIdx++}`} className={markClass}>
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

  // Side-by-side Editorial comparison cards: old version vs verified live version.
  return (
    <div className="studio-view grid grid-cols-1 gap-3 md:grid-cols-2">
      <div className="space-y-2 rounded-[14px] border border-border bg-surface-subtle p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="rounded-full bg-card px-2 py-0.5 text-[11px] font-semibold text-muted-foreground shadow-pill">
            Before{olderVersion ? ` · v${olderVersion}` : ""}
          </span>
          <span className="text-[11px] text-muted-foreground">Superseded</span>
        </div>
        <p className="font-serif text-[14px] leading-relaxed text-muted-foreground">
          {highlightChangedNumbers(
            earlier.content,
            newNums,
            "bg-transparent text-muted-foreground line-through decoration-warn",
          )}
        </p>
      </div>

      <div className="space-y-2 rounded-[14px] border border-brand/45 bg-card p-4 shadow-sheet">
        <div className="flex items-center justify-between gap-2">
          <span className="rounded-full bg-verified-soft px-2 py-0.5 text-[11px] font-semibold text-verified">
            Now{newerVersion ? ` · v${newerVersion}` : ""}
          </span>
          <span className="text-[11px] font-medium text-verified">Current</span>
        </div>
        <p className="font-serif text-[14px] leading-relaxed text-foreground">
          {highlightChangedNumbers(
            newer.content,
            oldNums,
            "rounded-[3px] bg-highlight px-1 font-semibold text-foreground",
          )}
        </p>
      </div>
    </div>
  );
}
