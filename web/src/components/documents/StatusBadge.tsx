import { AlertCircle, Check, Clock, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { VersionSummaryDto } from "@/lib/types";

interface StatusBadgeProps {
  version?: VersionSummaryDto | null;
  status?: string;
  stage?: string | null;
  runAfter?: string | null;
  errorMessage?: string | null;
  hideReady?: boolean;
}

function processingLabel(stage: string | null): string {
  if (!stage) return "Processing";
  if (stage.toLowerCase() === "scanning") return "Checking for viruses";
  return `Processing (${stage.toLowerCase()})`;
}

export function StatusBadge({
  version,
  status,
  stage,
  runAfter,
  errorMessage,
  hideReady = false,
}: StatusBadgeProps) {
  const effectiveStatus = version?.status ?? status;
  const effectiveStage = version?.stage ?? stage ?? null;
  const effectiveRunAfter = version?.runAfter ?? runAfter ?? null;
  const effectiveError = version?.errorMessage ?? errorMessage ?? null;

  if (!effectiveStatus) {
    return null;
  }

  if (effectiveStatus === "READY") {
    if (hideReady) return null;
    return (
      <Badge variant="verified">
        <Check className="size-3" />
        Ready
      </Badge>
    );
  }

  if (effectiveStatus === "QUEUED") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Clock className="size-3 shrink-0" />
        <span>{effectiveRunAfter ? "Retrying shortly" : "Queued"}</span>
      </span>
    );
  }

  if (effectiveStatus === "PROCESSING") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3 shrink-0 animate-spin" />
        <span>{processingLabel(effectiveStage)}</span>
      </span>
    );
  }

  if (effectiveStatus === "FAILED") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
            <AlertCircle className="size-3 shrink-0" />
            <span>Failed</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs text-xs">
          {effectiveError ?? "Processing failed"}
        </TooltipContent>
      </Tooltip>
    );
  }

  if (effectiveStatus === "SUPERSEDED") {
    return <Badge variant="warn">Superseded</Badge>;
  }

  return (
    <span className="text-xs text-muted-foreground capitalize">
      {effectiveStatus.toLowerCase()}
    </span>
  );
}
