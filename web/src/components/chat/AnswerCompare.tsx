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

  // A plain sentence with an inline action, like an "edited" note in a messaging app.
  return (
    <p role="note" className={`text-xs leading-relaxed ${isWarn ? "text-warn" : "text-muted-foreground"}`}>
      {isWarn ? (
        <AlertTriangle className="mr-1 inline size-3.5 -translate-y-px" aria-hidden="true" />
      ) : null}
      {copy}
      {onReask ? (
        <button
          type="button"
          disabled={busy}
          onClick={onReask}
          className="ml-2 inline-flex items-center gap-1 font-medium text-brand-strong hover:underline disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {busy ? <RotateCw className="size-3 animate-spin" aria-hidden="true" /> : null}
          Re-ask on version {info.newVersionNumber}
        </button>
      ) : null}
    </p>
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

  // Before/now lines like an edit history: old numbers struck through, new ones marked.
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-l-2 border-border py-0.5 pl-3 text-sm">
      <dt className="pt-0.5 text-xs text-muted-foreground">
        Before{olderVersion ? ` (v${olderVersion})` : ""}
      </dt>
      <dd className="font-serif leading-relaxed text-muted-foreground">
        {highlightChangedNumbers(
          earlier.content,
          newNums,
          "bg-transparent text-muted-foreground line-through decoration-warn",
        )}
      </dd>
      <dt className="pt-0.5 text-xs text-muted-foreground">
        Now{newerVersion ? ` (v${newerVersion})` : ""}
      </dt>
      <dd className="font-serif leading-relaxed text-foreground">
        {highlightChangedNumbers(
          newer.content,
          oldNums,
          "rounded-[2px] bg-highlight px-0.5 font-semibold text-foreground",
        )}
      </dd>
    </dl>
  );
}
