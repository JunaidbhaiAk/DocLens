import { Badge } from "@/components/ui/badge";
import type { VersionSummaryDto } from "@/lib/types";

interface StatusBadgeProps {
  version?: VersionSummaryDto | null;
  status?: string;
  stage?: string | null;
  errorMessage?: string | null;
}

export function StatusBadge({ version, status, stage, errorMessage }: StatusBadgeProps) {
  const effectiveStatus = version?.status ?? status;
  const effectiveStage = version?.stage ?? stage ?? null;
  const effectiveError = version?.errorMessage ?? errorMessage ?? null;

  if (!effectiveStatus) {
    return <Badge variant="outline">Unknown</Badge>;
  }

  if (effectiveStatus === "QUEUED") {
    return (
      <Badge
        variant="secondary"
        className="bg-amber-500/10 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
      >
        Queued
      </Badge>
    );
  }

  if (effectiveStatus === "PROCESSING") {
    const label = effectiveStage ? `Processing · ${effectiveStage}` : "Processing";
    return (
      <Badge
        variant="secondary"
        className="bg-amber-500/10 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
      >
        {label}
      </Badge>
    );
  }

  if (effectiveStatus === "READY") {
    return (
      <Badge
        variant="secondary"
        className="bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
      >
        Ready
      </Badge>
    );
  }

  if (effectiveStatus === "FAILED") {
    const reason = effectiveError ?? "Processing failed";
    return (
      <Badge variant="destructive" title={reason}>
        Failed
      </Badge>
    );
  }

  return <Badge variant="outline">{effectiveStatus}</Badge>;
}
