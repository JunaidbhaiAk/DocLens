"use client";

import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import { Button } from "@/components/ui/button";
import {
  applyTextLayerHighlight,
  clearTextLayerHighlights,
  pageTextMatchesSupporting,
} from "@/lib/pdfHighlight";

pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

interface PdfPageProxyLike {
  getTextContent: () => Promise<{ items: Array<{ str?: unknown }> }>;
}

interface PdfDocumentProxyLike {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxyLike>;
}

interface PdfViewerProps {
  documentId: string;
  versionId: string;
  initialPage?: number;
  pageEnd?: number | null;
  highlightText?: string | null;
}

export default function PdfViewer({
  documentId,
  versionId,
  initialPage = 1,
  pageEnd = null,
  highlightText = null,
}: PdfViewerProps) {
  const [numPages, setNumPages] = useState<number>(0);
  const [pageNumber, setPageNumber] = useState<number>(Math.max(1, initialPage));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [highlightStatus, setHighlightStatus] = useState<string | null>(null);
  const pageContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPageNumber(Math.max(1, initialPage));
    setHighlightStatus(null);
  }, [initialPage, pageEnd, highlightText, documentId, versionId]);

  const fileSource = useMemo(
    () => ({
      url: `/api/documents/${documentId}/versions/${versionId}/file`,
      withCredentials: true,
    }),
    [documentId, versionId],
  );

  const runHighlight = useCallback(() => {
    const container = pageContainerRef.current;
    if (!container) return;

    if (!highlightText) {
      clearTextLayerHighlights(container);
      setHighlightStatus(null);
      return;
    }

    const found = applyTextLayerHighlight(container, highlightText);
    setHighlightStatus(
      found
        ? `Highlighted on page ${pageNumber}`
        : "Couldn't highlight the exact text on this page. The supporting text is shown in the source panel.",
    );
  }, [highlightText, pageNumber]);

  const handleLoadSuccess = async (pdf: unknown) => {
    const doc = pdf as PdfDocumentProxyLike;
    const total = doc.numPages;
    setNumPages(total);
    setLoadError(null);

    const start = Math.min(Math.max(1, initialPage), total);
    const end = pageEnd ? Math.min(Math.max(start, pageEnd), total) : start;

    if (highlightText && end > start) {
      for (let p = start; p <= end; p++) {
        try {
          const pdfPage = await doc.getPage(p);
          const textContent = await pdfPage.getTextContent();
          const pageText = textContent.items
            .map((it) => (typeof it.str === "string" ? it.str : ""))
            .join(" ");
          if (pageTextMatchesSupporting(pageText, highlightText)) {
            setPageNumber(p);
            return;
          }
        } catch {
          // Fall back to initialPage cleanly if text scan fails on a page
        }
      }
    }

    setPageNumber(start);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-[13px]">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pageNumber <= 1}
            onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={numPages === 0 || pageNumber >= numPages}
            onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))}
          >
            Next
          </Button>
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">
          {numPages > 0 ? `Page ${pageNumber} of ${numPages}` : "Loading PDF…"}
        </span>
      </div>

      {highlightStatus ? (
        <p
          role="status"
          className="rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground"
        >
          {highlightStatus}
        </p>
      ) : null}

      {loadError ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive"
        >
          {loadError}
        </p>
      ) : null}

      <div
        ref={pageContainerRef}
        className="flex justify-center overflow-auto rounded-md border border-border bg-muted/20 p-4"
      >
        <Document
          file={fileSource}
          onLoadSuccess={(pdf) => void handleLoadSuccess(pdf)}
          onLoadError={() => {
            setLoadError("Unable to load PDF preview.");
          }}
          loading={<p className="py-8 text-[13px] text-muted-foreground">Loading document…</p>}
        >
          <Page
            pageNumber={pageNumber}
            width={640}
            onRenderTextLayerSuccess={() => {
              requestAnimationFrame(() => runHighlight());
            }}
          />
        </Document>
      </div>
    </div>
  );
}
