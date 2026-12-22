"use client";

import { cn } from "cn";
import type { ButtonHTMLAttributes } from "react";
import type { KeyDateDto } from "@/lib/types";
import { eventName, MARK_COLOR } from "./events";

interface EventMarkProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  item: KeyDateDto;
  past: boolean;
}

/** One event as a highlighter mark: soft fill and a left rule in the type colour. */
export function EventMark({ item, past, className, children, ...props }: EventMarkProps) {
  return (
    <button
      type="button"
      data-event
      aria-haspopup="dialog"
      aria-label={eventName(item)}
      className={cn(
        "block w-full rounded-[4px] border-l-[3px] px-1.5 py-0.5 text-left outline-none transition-colors duration-[120ms] focus-visible:ring-2 focus-visible:ring-ring",
        MARK_COLOR[item.type],
        past
          ? "border-l-[color-mix(in_srgb,var(--mark)_45%,transparent)] bg-[color-mix(in_srgb,var(--mark)_6%,transparent)] text-foreground/75 hover:bg-[color-mix(in_srgb,var(--mark)_12%,transparent)]"
          : "border-l-(--mark) bg-[color-mix(in_srgb,var(--mark)_13%,transparent)] text-foreground hover:bg-[color-mix(in_srgb,var(--mark)_23%,transparent)]",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
