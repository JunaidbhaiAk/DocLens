import { Loader2 } from "lucide-react";
import type { VersionSummaryDto } from "@/lib/types";

interface StatusBadgeProps {
  version?: VersionSummaryDto | null;
  status?: string;
  stage?: string | null;
  errorMessage?: string | null;
}

export function StatusBadge({ version, status, errorMessage }: StatusBadgeProps) {
  const effectiveStatus = version?.status ?? status;
  const effectiveError = version?.errorMessage ?? errorMessage ?? null;

  if (!effectiveStatus || effectiveStatus === "READY") {
    return null;
  }

  if (effectiveStatus === "QUEUED" || effectiveStatus === "PROCESSING") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        <span>Processing</span>
      </span>
    );
  }

  if (effectiveStatus === "FAILED") {
    return (
      <span
        title={effectiveError ?? "Processing failed"}
        className="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium text-red-600 bg-red-500/10 dark:text-red-400"
      >
        Failed
      </span>
    );
  }

  return (
    <span className="text-xs text-muted-foreground capitalize">
      {effectiveStatus.toLowerCase()}
    </span>
  );
}
