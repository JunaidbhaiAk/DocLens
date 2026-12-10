import { Badge } from "@/components/ui/badge";
import type { VersionSummaryDto } from "@/lib/types";

export function StatusBadge({ version }: { version: VersionSummaryDto | null }) {
  if (!version) {
    return <Badge variant="outline">Unknown</Badge>;
  }

  if (version.status === "QUEUED") {
    return <Badge variant="secondary">Queued</Badge>;
  }

  if (version.status === "PROCESSING") {
    const label = version.stage ? `Processing · ${version.stage}` : "Processing";
    return <Badge variant="secondary">{label}</Badge>;
  }

  if (version.status === "READY") {
    return <Badge>Ready</Badge>;
  }

  if (version.status === "FAILED") {
    const reason = version.errorMessage ?? "Processing failed";
    return (
      <Badge variant="destructive" title={reason}>
        Failed: {reason}
      </Badge>
    );
  }

  return <Badge variant="outline">{version.status}</Badge>;
}
