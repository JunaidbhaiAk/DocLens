"use client";

import { cn } from "cn";

interface SegmentedProps<T extends string> {
  label: string;
  options: readonly [{ value: T; text: string }, { value: T; text: string }];
  value: T;
  onChange: (value: T) => void;
}

/** A two-way switch whose thumb slides to the chosen side. */
export function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      className="relative grid h-11 shrink-0 grid-cols-2 rounded-[10px] bg-muted p-0.5 sm:h-8 dark:border dark:border-border"
    >
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-lg border border-border bg-card transition-transform duration-150 ease-[cubic-bezier(0.2,0,0,1)] dark:border-input",
          value === options[1].value && "translate-x-full",
        )}
      />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "relative min-w-16 rounded-lg px-3 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === option.value ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.text}
        </button>
      ))}
    </div>
  );
}
