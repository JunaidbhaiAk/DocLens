"use client";

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Spinner } from "@/components/ui/Spinner";
import { formatDisplayName } from "@/lib/format";
import type { ScanStateSummary } from "@/lib/keyDates";

interface KeyDateStatusNoticesProps {
  summary: ScanStateSummary;
  scanningRequest: boolean;
  scanError: string | null;
  onScan: () => void;
}

function formatNames(titles: string[]): string {
  return titles.map(formatDisplayName).join(", ");
}

export function KeyDateStatusNotices({
  summary,
  scanningRequest,
  scanError,
  onScan,
}: KeyDateStatusNoticesProps) {
  const showScanCard = summary.notScanned.length > 0 || summary.failed.length > 0;
  const hasAny =
    scanError !== null ||
    summary.scanning.length > 0 ||
    showScanCard ||
    summary.capped.length > 0;

  if (!hasAny) return null;

  const notScannedCount = summary.notScanned.length;
  const scanningCount = summary.scanning.length;
  const failedNames = formatNames(summary.failed.map((d) => d.title));
  const cappedNames = formatNames(summary.capped.map((d) => d.title));

  return (
    <div role="group" aria-label="Document scan status" className="space-y-2.5">
      {scanError ? <ErrorBanner message={scanError} onRetry={onScan} /> : null}

      {scanningCount > 0 ? (
        <div className="rounded-[10px] border border-border bg-card px-3.5 py-2.5">
          <Spinner
            label={
              scanningCount === 1
                ? "Scanning 1 document for key dates."
                : `Scanning ${scanningCount} documents for key dates.`
            }
          />
        </div>
      ) : null}

      {showScanCard ? (
        <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-card px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1 text-[13px]">
            {notScannedCount > 0 ? (
              <p className="text-foreground">
                {notScannedCount === 1
                  ? "1 document has not been scanned yet."
                  : `${notScannedCount} documents have not been scanned yet.`}
              </p>
            ) : null}
            {summary.failed.length > 0 ? (
              <p className="break-words text-destructive">
                Scan failed for {failedNames}.
              </p>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={scanningRequest}
            onClick={onScan}
            className="shrink-0 self-start sm:self-center"
          >
            <RefreshCw
              aria-hidden="true"
              className={`size-3.5 ${scanningRequest ? "animate-spin" : ""}`}
            />
            {scanningRequest ? "Starting scan…" : "Scan documents"}
          </Button>
        </div>
      ) : null}

      {summary.capped.length > 0 ? (
        <div className="rounded-[10px] border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn">
          <p className="break-words">
            The list may be incomplete for {cappedNames}.
          </p>
        </div>
      ) : null}
    </div>
  );
}
