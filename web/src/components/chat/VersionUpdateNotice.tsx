import { GitCompareArrows, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export function VersionUpdateNotice({
  outdatedCount,
  onDismiss,
  onJumpOutdated,
}: {
  outdatedCount: number;
  onDismiss: () => void;
  onJumpOutdated?: () => void;
}) {
  return (
    <div className="mx-3 mb-3 rounded-[14px] border border-border-strong bg-card p-3.5 shadow-sheet">
      <div className="flex items-start justify-between gap-2">
        <p className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-foreground">
          <GitCompareArrows className="size-3.5 text-warn" aria-hidden="true" />
          Version update detected
        </p>
        <button
          type="button"
          aria-label="Dismiss version update notice"
          onClick={onDismiss}
          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        {outdatedCount === 1
          ? "1 answer in this chat cites an older version."
          : `${outdatedCount} answers in this chat cite older versions.`}
      </p>
      {onJumpOutdated ? (
        <Button
          type="button"
          variant="brand"
          size="sm"
          className="mt-2.5 h-7 w-full text-xs"
          onClick={onJumpOutdated}
        >
          Jump to outdated answer
        </Button>
      ) : null}
    </div>
  );
}
