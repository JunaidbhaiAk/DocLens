"use client";

import { Check, Copy, ExternalLink, Info, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { formatDisplayName } from "@/lib/format";
import type { CitationDto } from "@/lib/types";

export function MobileInlinePreview({
  citation,
  onClose,
  onOpenPdf,
}: {
  citation: CitationDto;
  onClose?: () => void;
  onOpenPdf?: (citation: CitationDto) => void;
}) {
  const [quoteCopied, setQuoteCopied] = useState(false);
  const title = formatDisplayName(citation.documentTitle ?? "Document");
  const excerpt = citation.supportingText ?? citation.quote ?? "";
  const exactFound = Boolean(citation.supportingText);

  async function handleCopyQuote() {
    if (!excerpt) return;
    try {
      await navigator.clipboard.writeText(excerpt);
      setQuoteCopied(true);
      window.setTimeout(() => setQuoteCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  }

  return (
    <div className="space-y-2.5 rounded-[12px] border border-border bg-sidebar p-3.5 md:hidden">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileIcon type={mimeToFileType(citation.mimeType)} />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-semibold text-foreground">{title}</p>
            <p className="text-xs tabular-nums text-muted-foreground">
              [{citation.marker}]
              {citation.versionNumber !== null ? ` · v${citation.versionNumber}` : ""}
              {citation.pageStart !== null ? ` · Page ${citation.pageStart}` : ""}
            </p>
          </div>
        </div>
        {onClose ? (
          <button
            type="button"
            aria-label="Close source preview"
            onClick={onClose}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-4" />
          </button>
        ) : null}
      </div>

      {citation.sourceDeleted ? (
        <div className="rounded-[10px] border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
          Source deleted. Reference [{citation.marker}] is no longer available.
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5 text-xs">
            {exactFound ? (
              <span className="inline-flex items-center gap-1 font-medium text-verified">
                <Check className="size-3.5 shrink-0" />
                Exact line found
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Info className="size-3.5 shrink-0" />
                Couldn&apos;t highlight exact line
              </span>
            )}
          </div>

          {excerpt ? (
            <div className="rounded-[10px] border border-brand/30 bg-sheet p-3 font-serif text-sm leading-relaxed text-foreground">
              <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
                {excerpt}
              </ReactMarkdown>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {citation.documentId && citation.versionId && citation.mimeType === "application/pdf" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenPdf?.(citation)}
              >
                <ExternalLink className="size-3.5" />
                Open full page
              </Button>
            ) : citation.documentId ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/documents/${citation.documentId}`}>
                  <ExternalLink className="size-3.5" />
                  Open document
                </Link>
              </Button>
            ) : null}
            {excerpt ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => void handleCopyQuote()}>
                {quoteCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {quoteCopied ? "Copied" : "Copy quote"}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
