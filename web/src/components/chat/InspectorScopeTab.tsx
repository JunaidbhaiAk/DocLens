"use client";

import Link from "next/link";
import { formatDisplayName } from "@/lib/format";
import type { DocumentListDto } from "@/lib/types";
import { cn } from "@/lib/utils";

interface InspectorScopeTabProps {
  readyDocs: DocumentListDto[];
  isAllScope: boolean;
  isDocInScope: (doc: DocumentListDto) => boolean;
  onToggleScopeDoc?: (docId: string) => void;
  onResetScope?: () => void;
  scopeBusy: boolean;
}

export function InspectorScopeTab({
  readyDocs,
  isAllScope,
  isDocInScope,
  onToggleScopeDoc,
  onResetScope,
  scopeBusy,
}: InspectorScopeTabProps) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Switch documents on or off for this chat.
        </p>
        {!isAllScope && onResetScope ? (
          <button
            type="button"
            disabled={scopeBusy}
            onClick={onResetScope}
            className="shrink-0 text-xs font-medium text-brand-strong hover:underline disabled:opacity-50"
          >
            Use all
          </button>
        ) : null}
      </div>
      {readyDocs.length === 0 ? (
        <p className="rounded-[12px] border border-border bg-card p-4 text-xs text-muted-foreground">
          No ready documents yet. Upload a file to include it here.
        </p>
      ) : (
        <div className="space-y-2">
          {readyDocs.map((doc) => (
            <ScopeDocumentRow
              key={doc.id}
              doc={doc}
              enabled={isDocInScope(doc)}
              scopeBusy={scopeBusy}
              onToggle={onToggleScopeDoc}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ScopeDocumentRow({
  doc,
  enabled,
  scopeBusy,
  onToggle,
}: {
  doc: DocumentListDto;
  enabled: boolean;
  scopeBusy: boolean;
  onToggle?: (docId: string) => void;
}) {
  const ver = doc.currentVersion;
  return (
    <div
      className="studio-card flex items-start justify-between gap-3 rounded-[12px] border border-border bg-card px-3.5 py-2.5"
    >
      <div className="min-w-0">
        <Link
          href={`/documents/${doc.id}`}
          className="block truncate text-[13px] font-semibold text-foreground hover:text-brand-strong"
        >
          {formatDisplayName(doc.title)}
        </Link>
        <p className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
          v{ver?.versionNumber ?? 1}
          {ver?.pageCount ? ` · ${ver.pageCount} pp` : ""}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={`Include ${formatDisplayName(doc.title)} in scope`}
        disabled={scopeBusy || !onToggle}
        onClick={() => onToggle?.(doc.id)}
        className={cn(
          "relative mt-0.5 h-[20px] w-[36px] shrink-0 rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
          enabled ? "bg-brand-strong" : "bg-border-strong",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "absolute top-[2px] left-[2px] size-4 rounded-full bg-white shadow-xs transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
            enabled && "translate-x-4",
          )}
        />
      </button>
    </div>
  );
}
