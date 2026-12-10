"use client";

import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { useEffect, useMemo, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import { Button } from "@/components/ui/button";

pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

interface PdfViewerProps {
  documentId: string;
  versionId: string;
  initialPage?: number;
}

export default function PdfViewer({ documentId, versionId, initialPage = 1 }: PdfViewerProps) {
  const [numPages, setNumPages] = useState<number>(0);
  const [pageNumber, setPageNumber] = useState<number>(initialPage);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    setPageNumber(Math.max(1, initialPage));
  }, [initialPage, documentId, versionId]);

  const fileSource = useMemo(
    () => ({
      url: `/api/documents/${documentId}/versions/${versionId}/file`,
      withCredentials: true,
    }),
    [documentId, versionId],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between rounded-md border bg-muted/40 px-3 py-2 text-sm">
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
        <span className="text-xs text-muted-foreground">
          {numPages > 0 ? `Page ${pageNumber} of ${numPages}` : "Loading PDF..."}
        </span>
      </div>

      {loadError ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {loadError}
        </p>
      ) : null}

      <div className="flex justify-center overflow-auto rounded-md border bg-muted/20 p-4">
        <Document
          file={fileSource}
          onLoadSuccess={({ numPages: total }) => {
            setNumPages(total);
            setLoadError(null);
            setPageNumber((current) => Math.min(Math.max(1, current), total));
          }}
          onLoadError={() => {
            setLoadError("Unable to load PDF preview.");
          }}
          loading={<p className="py-8 text-sm text-muted-foreground">Loading document...</p>}
        >
          <Page pageNumber={pageNumber} width={640} />
        </Document>
      </div>
    </div>
  );
}
