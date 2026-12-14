"use client";

import { Button } from "@/components/ui/button";

interface ErrorBannerProps {
  message: string;
  onRetry?: () => void;
  variant?: "error" | "warning";
}

export function ErrorBanner({ message, onRetry, variant = "error" }: ErrorBannerProps) {
  const style =
    variant === "warning"
      ? "border-warn/40 bg-warn-soft text-warn"
      : "border-destructive/40 bg-destructive/10 text-destructive";

  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-3 py-2 text-sm ${style}`}
    >
      <span>{message}</span>
      {onRetry ? (
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}
