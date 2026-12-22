"use client";

import { ChevronDown } from "lucide-react";
import { useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { KeyDateDto } from "@/lib/types";
import { KeyDateRow } from "./KeyDateRow";

export interface KeyDateGroupEntry {
  item: KeyDateDto;
  daysLeft: number | null;
}

interface KeyDateGroupProps {
  id: string;
  title: string;
  entries: KeyDateGroupEntry[];
  collapsible?: boolean;
  defaultOpen?: boolean;
  onSelectItem: (item: KeyDateDto) => void;
}

export function KeyDateGroup({
  id,
  title,
  entries,
  collapsible = false,
  defaultOpen = true,
  onSelectItem,
}: KeyDateGroupProps) {
  const [open, setOpen] = useState(defaultOpen);

  if (entries.length === 0) return null;

  const list = (
    <div className="overflow-hidden rounded-[14px] border border-border bg-card">
      <ul className="divide-y divide-border">
        {entries.map(({ item, daysLeft }) => (
          <KeyDateRow
            key={item.id}
            item={item}
            daysLeft={daysLeft}
            onSelect={onSelectItem}
          />
        ))}
      </ul>
    </div>
  );

  if (collapsible) {
    return (
      <section aria-labelledby={id}>
        <Collapsible open={open} onOpenChange={setOpen} className="space-y-2.5">
          <h2 id={id}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md py-1 text-left text-[12.5px] font-semibold text-muted-foreground transition-colors duration-[120ms] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronDown
                  aria-hidden="true"
                  className={`size-4 shrink-0 text-muted-foreground transition-transform duration-[120ms] ${
                    open ? "rotate-0" : "-rotate-90"
                  }`}
                />
                <span>{title}</span>
                <span className="text-xs font-normal tabular-nums text-muted-foreground">
                  {entries.length}
                </span>
              </button>
            </CollapsibleTrigger>
          </h2>
          <CollapsibleContent>{list}</CollapsibleContent>
        </Collapsible>
      </section>
    );
  }

  return (
    <section aria-labelledby={id} className="space-y-2.5">
      <div className="flex items-center gap-2">
        <h2 id={id} className="text-[12.5px] font-semibold text-muted-foreground">
          {title}
        </h2>
        <span className="text-xs tabular-nums text-muted-foreground">
          {entries.length}
        </span>
      </div>
      {list}
    </section>
  );
}
