"use client";

import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatDisplayName } from "@/lib/format";
import type { MessageDto } from "@/lib/types";

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

// Built only from data stored with the message, so it also shows after a reload.
export function AnswerSummary({ message }: { message: MessageDto }) {
  if (message.status !== "COMPLETE") return null;
  const cites = message.citations.filter((c) => c.documentId !== null);
  if (cites.length === 0) return null;

  const passages = new Set(cites.map((c) => c.chunkId ?? c.id)).size;
  const docs = new Map<string, { title: string; pages: Set<number> }>();
  for (const c of cites) {
    const id = c.documentId as string;
    const entry = docs.get(id) ?? { title: c.documentTitle ?? "Document", pages: new Set<number>() };
    if (c.pageStart !== null) entry.pages.add(c.pageStart);
    docs.set(id, entry);
  }

  // The server checks every kept [n] marker against the sources it sent, so cited passages are
  // verified by construction. The only partial count we store is for numbers in the answer.
  const v = message.verification;
  const checked =
    v && v.totalNumbers > 0
      ? `${Math.max(v.totalNumbers - v.unverifiedCount - v.badCalculations, 0)}/${v.totalNumbers} numbers verified`
      : `${plural(cites.length, "citation")} verified`;

  return (
    <Collapsible className="font-sans text-xs text-muted-foreground">
      <CollapsibleTrigger className="group inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
        <ChevronRight
          className="size-3.5 transition-transform group-data-[state=open]:rotate-90"
          aria-hidden="true"
        />
        <span>
          {plural(passages, "passage")} from {plural(docs.size, "document")} · {checked}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1.5 space-y-1.5 pl-[18px]">
        {[...docs].map(([id, d]) => (
          <div key={id} className="flex flex-wrap items-center gap-1">
            <span className="text-foreground">{formatDisplayName(d.title)}</span>
            {[...d.pages]
              .sort((a, b) => a - b)
              .map((p) => (
                <Badge key={p} variant="secondary" className="font-normal">
                  p.{p}
                </Badge>
              ))}
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
