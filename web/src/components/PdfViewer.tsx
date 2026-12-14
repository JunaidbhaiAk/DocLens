"use client";

import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { Check, ChevronLeft, ChevronRight, Info, Minus, Plus } from "lucide-react";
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
  const [zoom, setZoom] = useState<number>(1);
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const hasScrolledKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setPageNumber(Math.max(1, initialPage));
    setHighlightState(null);
    hasScrolledKeyRef.current = null;
  }, [initialPage, pageEnd, highlightText, documentId, versionId]);

  // Fit the page to the available width (no fixed cap), so the PDF uses all the room it has.
  useEffect(() => {
    const el = pageContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    const padding = compact ? 16 : 32;
    let rafId = 0;
    const update = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const next = Math.max(240, Math.min(1000, Math.floor(el.clientWidth - padding)));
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

      <div ref={pageContainerRef} className="relative rounded-[10px] border border-border bg-muted/40">
        {/* Page + zoom controls float on the page instead of a separate toolbar row. */}
        <div className="absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-full border border-border bg-card/95 p-0.5 text-xs tabular-nums text-muted-foreground shadow-sm backdrop-blur-sm">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Previous page"
            disabled={pageNumber <= 1}
            onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="size-3.5" />
          </Button>
          <span className="min-w-10 text-center" aria-live="polite">
            {numPages > 0 ? `${pageNumber} / ${numPages}` : "…"}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Next page"
            disabled={numPages === 0 || pageNumber >= numPages}
            onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))}
          >
            <ChevronRight className="size-3.5" />
          </Button>
          <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Zoom out"
            disabled={zoom <= ZOOM_LEVELS[0]!}
            onClick={() => setZoom((z) => stepZoom(z, -1))}
          >
            <Minus className="size-3.5" />
          </Button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            aria-label="Fit page to width"
            className="min-w-10 rounded-full px-1 text-center hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {zoom === 1 ? "Fit" : `${Math.round(zoom * 100)}%`}
          </button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Zoom in"
            disabled={zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!}
            onClick={() => setZoom((z) => stepZoom(z, 1))}
          >
            <Plus className="size-3.5" />
          </Button>
        </div>

        <div className={`overflow-auto ${compact ? "p-2" : "p-4"}`}>
          <div className="mx-auto w-fit overflow-hidden rounded-[6px] bg-sheet shadow-sheet">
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
                width={Math.round(measuredWidth * zoom)}
                onRenderTextLayerSuccess={handleTextLayerRendered}
              />
            </Document>
          </div>
        </div>
      </div>
    </div>
  );
}

const ZOOM_LEVELS = [1, 1.25, 1.5, 2] as const;

function stepZoom(current: number, direction: 1 | -1): number {
  const idx = ZOOM_LEVELS.findIndex((z) => z === current);
  const next = ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, Math.max(0, idx + direction))];
  return next ?? 1;
}
