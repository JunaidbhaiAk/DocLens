"use client";

import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { Check, ChevronLeft, ChevronRight, Info } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  compact?: boolean;
}

export default function PdfViewer({
  documentId,
  versionId,
  initialPage = 1,
  pageEnd = null,
  highlightText = null,
  compact = false,
}: PdfViewerProps) {
  const [numPages, setNumPages] = useState<number>(0);
  const [pageNumber, setPageNumber] = useState<number>(Math.max(1, initialPage));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [highlightState, setHighlightState] = useState<{
    found: boolean;
    message: string;
  } | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(compact ? 380 : 640);
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const hasScrolledKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setPageNumber(Math.max(1, initialPage));
    setHighlightState(null);
    hasScrolledKeyRef.current = null;
  }, [initialPage, pageEnd, highlightText, documentId, versionId]);

  useEffect(() => {
    if (!compact) {
      setMeasuredWidth(640);
      return;
    }
    const el = pageContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    let rafId = 0;
    const update = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const next = Math.max(240, Math.min(440, Math.floor(el.clientWidth - 16)));
        setMeasuredWidth((prev) => (Math.abs(prev - next) >= 8 ? next : prev));
      });
    };
    update();

    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [compact]);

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
      setHighlightState(null);
      return;
    }

    // Text layer might still be mounting when page changes; wait for onRenderTextLayerSuccess
    if (!container.querySelector(".react-pdf__Page__textContent")) {
      return;
    }

    const scrollKey = `${documentId}:${versionId}:${pageNumber}:${highlightText}`;
    const shouldScroll = !compact && hasScrolledKeyRef.current !== scrollKey;
    const found = applyTextLayerHighlight(container, highlightText, { scroll: shouldScroll });
    if (found && shouldScroll) {
      hasScrolledKeyRef.current = scrollKey;
    }
    setHighlightState(
      found
        ? { found: true, message: `Highlighted on page ${pageNumber}` }
        : {
            found: false,
            message:
              "Couldn't highlight the exact text on this page. The supporting text is shown in the source panel.",
          },
    );
  }, [compact, documentId, highlightText, pageNumber, versionId]);

  useEffect(() => {
    const rafId = requestAnimationFrame(() => runHighlight());
    return () => cancelAnimationFrame(rafId);
  }, [runHighlight]);

  // react-pdf rebuilds the whole text layer (wiping our highlight classes) whenever this
  // callback's identity changes, so keep it stable and read the latest runHighlight from a ref.
  const runHighlightRef = useRef(runHighlight);
  useLayoutEffect(() => {
    runHighlightRef.current = runHighlight;
  }, [runHighlight]);
  const handleTextLayerRendered = useCallback(() => {
    requestAnimationFrame(() => runHighlightRef.current());
  }, []);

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
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-card px-2.5 py-1.5 text-[13px]">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size={compact ? "icon-xs" : "icon-sm"}
            aria-label="Previous page"
            disabled={pageNumber <= 1}
            onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size={compact ? "icon-xs" : "icon-sm"}
            aria-label="Next page"
            disabled={numPages === 0 || pageNumber >= numPages}
            onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))}
          >
            <ChevronRight className="size-3.5" />
          </Button>
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">
          {numPages > 0 ? `Page ${pageNumber} of ${numPages}` : "Loading PDF…"}
        </span>
      </div>

      {highlightState ? (
        <p
          role="status"
          className={`flex items-start gap-1.5 text-xs ${
            highlightState.found ? "font-medium text-verified" : "text-muted-foreground"
          }`}
        >
          {highlightState.found ? (
            <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{highlightState.message}</span>
        </p>
      ) : null}

      {loadError ? (
        <p
          role="alert"
          className="rounded-[10px] border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px] text-destructive"
        >
          {loadError}
        </p>
      ) : null}

      <div
        ref={pageContainerRef}
        className={`flex justify-center rounded-[10px] border border-border bg-muted/40 ${
          compact ? "overflow-hidden p-2" : "overflow-auto p-4"
        }`}
      >
        <div className="overflow-hidden rounded-[6px] bg-sheet shadow-sheet">
          <Document
            file={fileSource}
            onLoadSuccess={(pdf) => void handleLoadSuccess(pdf)}
            onLoadError={() => {
              setLoadError("Unable to load PDF preview.");
            }}
            loading={<p className="px-6 py-8 text-[13px] text-muted-foreground">Loading document…</p>}
          >
            <Page
              pageNumber={pageNumber}
              width={measuredWidth}
              onRenderTextLayerSuccess={handleTextLayerRendered}
            />
          </Document>
        </div>
      </div>
    </div>
  );
}
