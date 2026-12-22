"use client";

import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { SourcePanel } from "@/components/chat/SourcePanel";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageHeader } from "@/components/workspace/WorkspaceProvider";
import { formatDisplayName } from "@/lib/format";
import { toCitationFromKeyDate } from "@/lib/keyDates";
import type { CitationDto, KeyDateDto } from "@/lib/types";
import { AddToCalendarDialog } from "./AddToCalendarDialog";
import { KeyDatePdfDialog, type KeyDatePdfModalState } from "./KeyDatePdfDialog";
import { KeyDatesHeader } from "./KeyDatesHeader";
import { KeyDatesList } from "./KeyDatesList";
import { KeyDateStatusNotices } from "./KeyDateStatusNotices";
import { useKeyDates } from "./useKeyDates";

function KeyDatesSkeleton() {
  return (
    <div className="space-y-3" role="status" aria-label="Loading key dates">
      <Skeleton className="h-5 w-32" />
      <div className="space-y-2 rounded-[14px] border border-border bg-card p-3.5">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    </div>
  );
}

export function KeyDatesClient() {
  const state = useKeyDates();
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<KeyDateDto | null>(null);
  const [pdfModal, setPdfModal] = useState<KeyDatePdfModalState | null>(null);

  usePageHeader([{ label: "Home", href: "/home" }, { label: "Dates" }]);

  const selectedCitation = useMemo(
    () => (selectedItem ? toCitationFromKeyDate(selectedItem) : null),
    [selectedItem],
  );

  const openPdfDialog = useCallback((citation: CitationDto) => {
    if (!citation.documentId || !citation.versionId) return;
    setPdfModal({
      documentId: citation.documentId,
      versionId: citation.versionId,
      page: citation.pageStart ?? 1,
      pageEnd: citation.pageEnd,
      highlightText: citation.supportingText,
      title: formatDisplayName(citation.documentTitle ?? "Document"),
    });
  }, []);

  const hasDocuments = (state.data?.documents.length ?? 0) > 0;
  const noDatesFound = state.data !== null && state.data.dates.length === 0;
  const allScannedEmpty =
    hasDocuments &&
    noDatesFound &&
    state.summary.scanning.length === 0 &&
    state.summary.notScanned.length === 0 &&
    state.summary.failed.length === 0;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <KeyDatesHeader
        showCalendarButton={!state.loading && !state.error && hasDocuments}
        canExport={state.canExport}
        onOpenCalendar={() => setCalendarOpen(true)}
      />

      {state.loading ? (
        <KeyDatesSkeleton />
      ) : state.error ? (
        <ErrorBanner message={state.error} onRetry={state.retryLoad} />
      ) : !hasDocuments ? (
        <EmptyState
          title="No documents yet"
          description="Upload a document to find renewals, expiries, payments, and deadlines."
          action={
            <Button asChild variant="brand" size="sm">
              <Link href="/documents">Upload documents</Link>
            </Button>
          }
        />
      ) : (
        <div className="space-y-6">
          <KeyDateStatusNotices
            summary={state.summary}
            scanningRequest={state.scanningRequest}
            scanError={state.scanError}
            onScan={() => void state.handleScan()}
          />
          {allScannedEmpty ? (
            <EmptyState
              title="No key dates found"
              description="No renewals, expiries, payments, or deadlines were found in your documents."
            />
          ) : noDatesFound && state.summary.scannedCount > 0 ? (
            <p className="rounded-[14px] border border-dashed border-border bg-card/40 px-4 py-8 text-center text-[13px] text-muted-foreground">
              No key dates found in the scanned documents.
            </p>
          ) : null}
          {state.grouped ? (
            <KeyDatesList grouped={state.grouped} onSelectItem={setSelectedItem} />
          ) : null}
        </div>
      )}

      {state.today ? (
        <AddToCalendarDialog open={calendarOpen} today={state.today} onOpenChange={setCalendarOpen} />
      ) : null}

      <SourcePanel
        citation={selectedCitation}
        titleLabel="Source"
        onClose={() => setSelectedItem(null)}
        onOpenPdf={(citation) => {
          setSelectedItem(null);
          openPdfDialog(citation);
        }}
      />
      <KeyDatePdfDialog pdfModal={pdfModal} onClose={() => setPdfModal(null)} />
    </div>
  );
}
