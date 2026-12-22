"use client";

import dynamic from "next/dynamic";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

export interface KeyDatePdfModalState {
  documentId: string;
  versionId: string;
  page: number;
  pageEnd: number | null;
  highlightText: string | null;
  title: string;
}

interface KeyDatePdfDialogProps {
  pdfModal: KeyDatePdfModalState | null;
  onClose: () => void;
}

export function KeyDatePdfDialog({ pdfModal, onClose }: KeyDatePdfDialogProps) {
  return (
    <Dialog open={pdfModal !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{pdfModal?.title ?? "Document preview"}</DialogTitle>
        </DialogHeader>
        {pdfModal ? (
          <div className="max-h-[75vh] overflow-y-auto">
            <PdfViewer
              documentId={pdfModal.documentId}
              versionId={pdfModal.versionId}
              initialPage={pdfModal.page}
              pageEnd={pdfModal.pageEnd}
              highlightText={pdfModal.highlightText}
            />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
