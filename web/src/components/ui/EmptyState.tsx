import { FileText } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  actionLabel?: string;
  actionVariant?: "brand" | "outline";
  onAction?: () => void;
}

export function EmptyState({
  title,
  description,
  action,
  actionLabel,
  actionVariant = "brand",
  onAction,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-border bg-card/40 py-12 px-4 text-center">
      <div className="flex size-10 items-center justify-center rounded-full bg-highlight text-foreground">
        <FileText className="size-5" />
      </div>
      <p className="text-[13px] font-medium text-foreground">{title}</p>
      {description ? (
        <p className="max-w-sm text-xs text-muted-foreground">{description}</p>
      ) : null}
      {action ? (
        <div className="mt-2">{action}</div>
      ) : actionLabel && onAction ? (
        <Button type="button" variant={actionVariant} size="sm" onClick={onAction} className="mt-2">
          {actionLabel}
        </Button>
      ) : null}
    </div>
  );
}
