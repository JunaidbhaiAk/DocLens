"use client";

import dynamic from "next/dynamic";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDisplayName } from "@/lib/format";
import type { CitationDto } from "@/lib/types";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

export interface PdfPreview {
  documentId: string;
  versionId: string;
  page: number;
  pageEnd: number | null;
  highlightText: string | null;
  title: string;
}

export function toPdfPreview(citation: CitationDto): PdfPreview | null {
  if (!citation.documentId || !citation.versionId) return null;
  return {
    documentId: citation.documentId,
    versionId: citation.versionId,
    page: citation.pageStart ?? 1,
    pageEnd: citation.pageEnd,
    highlightText: citation.supportingText,
    title: formatDisplayName(citation.documentTitle ?? "Document"),
  };
}

export function PdfPreviewDialog({
  preview,
  onClose,
}: {
  preview: PdfPreview | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={preview !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{preview?.title ?? "Document preview"}</DialogTitle>
        </DialogHeader>
        {preview ? (
          <div className="max-h-[75vh] overflow-y-auto">
            <PdfViewer
              documentId={preview.documentId}
              versionId={preview.versionId}
              initialPage={preview.page}
              pageEnd={preview.pageEnd}
              highlightText={preview.highlightText}
            />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
