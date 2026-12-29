"use client";

import { AlertTriangle, ArrowRight, Check, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDisplayName, formatRelativeDate } from "@/lib/format";
import type {
  AffectedAnswerDto,
  VersionChangeItemDto,
  VersionChangeKind,
  VersionChangesResponseDto,
} from "@/lib/types";

interface ChangeSummaryViewProps {
  data: VersionChangesResponseDto;
  retrying: boolean;
  onRetry: () => void;
}

const GROUP_META: Array<{ kind: VersionChangeKind; heading: string }> = [
  { kind: "NUMBERS", heading: "Numbers and dates" },
  { kind: "CHANGED", heading: "Changed" },
  { kind: "ADDED", heading: "Added" },
  { kind: "REMOVED", heading: "Removed" },
];

function ChangeCard({
  item,
  fromVersion,
  toVersion,
}: {
  item: VersionChangeItemDto;
  fromVersion: number;
  toVersion: number;
}) {
  const isNumber = item.kind === "NUMBERS" && item.numberOld && item.numberNew;

  return (
    <div className="studio-card space-y-3 rounded-[14px] border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          {isNumber ? (
            <p className="text-[14px] font-semibold text-foreground">
              {item.numberLabel || item.title}:{" "}
              <span className="inline-flex items-center rounded-[4px] bg-highlight px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
                {item.numberOld} → {item.numberNew}
              </span>
            </p>
          ) : (
            <p className="text-[14px] font-semibold text-foreground">{item.title}</p>
          )}
          {item.sectionPath ? (
            <p className="text-xs text-muted-foreground">{item.sectionPath}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
          {item.oldPage !== null ? <span>v{fromVersion} p.{item.oldPage}</span> : null}
          {item.oldPage !== null && item.newPage !== null ? <span>·</span> : null}
          {item.newPage !== null ? <span>v{toVersion} p.{item.newPage}</span> : null}
        </div>
      </div>

      <div
        className={
          item.oldQuote && item.newQuote
            ? "grid grid-cols-1 gap-3 md:grid-cols-2"
            : "grid grid-cols-1 gap-3"
        }
      >
        {item.oldQuote ? (
          <div className="space-y-1">
            <p className="text-[12px] font-medium text-muted-foreground">
              Old wording (v{fromVersion})
            </p>
            <div className="rounded-[10px] border border-border bg-muted/50 p-3 font-serif text-sm leading-relaxed text-foreground">
              {item.oldQuote}
            </div>
          </div>
        ) : null}
        {item.newQuote ? (
          <div className="space-y-1">
            <p className="text-[12px] font-medium text-muted-foreground">
              New wording (v{toVersion})
            </p>
            <div className="rounded-[10px] border border-brand/35 bg-sheet p-3 font-serif text-sm leading-relaxed text-foreground shadow-sheet">
              {item.newQuote}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AffectedAnswerRow({ item }: { item: AffectedAnswerDto }) {
  return (
    <Link
      href={`/chat/${item.conversationId}#msg-${item.messageId}`}
      className="group flex items-start justify-between gap-3 px-4 py-3 text-[13px] transition-colors duration-[120ms] hover:bg-accent"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate font-semibold text-foreground">{item.question}</p>
        <p className="line-clamp-1 font-serif text-[13px] text-muted-foreground">
          {item.snippet}
        </p>
        <p className="text-xs text-muted-foreground">
          {item.chatTitle ?? "Untitled question"} · {formatRelativeDate(item.askedAt)}
        </p>
      </div>
      <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform duration-[120ms] group-hover:translate-x-0.5 group-hover:text-foreground" />
    </Link>
  );
}

export function ChangeSummaryView({ data, retrying, onRetry }: ChangeSummaryViewProps) {
  const [showAll, setShowAll] = useState(false);
  const { summary, answersAffected } = data;
  const visibleChanges = useMemo(
    () => (showAll ? summary.changes : summary.changes.slice(0, 10)),
    [showAll, summary.changes],
  );

  const grouped = useMemo(() => {
    return GROUP_META.map((group) => ({
      ...group,
      items: visibleChanges.filter((item) => item.kind === group.kind),
    })).filter((g) => g.items.length > 0);
  }, [visibleChanges]);

  const totalAffected = answersAffected.changed.length + answersAffected.unchanged.length;
  let summaryContent: ReactNode;
  if (summary.status === "PENDING") {
    summaryContent = (
      <div
        role="status"
        className="rounded-[14px] border border-border bg-card p-6 text-center text-[13px] leading-5 text-muted-foreground"
      >
        Comparing the two versions…
      </div>
    );
  } else if (summary.status === "UNAVAILABLE") {
    summaryContent = (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-warn/40 bg-warn-soft/60 p-4 text-[13px]">
        <span className="flex items-center gap-2 font-medium text-warn">
          <AlertTriangle className="size-4 shrink-0" />
          <span>Change summary unavailable for this version.</span>
        </span>
        <Button type="button" variant="outline" size="sm" disabled={retrying} onClick={onRetry}>
          <RefreshCw className={`size-3.5 ${retrying ? "animate-spin" : ""}`} />
          Try again
        </Button>
      </div>
    );
  } else if (summary.totalChanges === 0) {
    summaryContent = (
      <div className="rounded-[14px] border border-border bg-card p-6 text-center text-sm text-muted-foreground">
        No changes to the wording found.
      </div>
    );
  } else {
    summaryContent = (
      <div className="space-y-6">
        {summary.mostlyChanged ? (
          <div className="rounded-[10px] border border-warn/40 bg-warn-soft/60 px-4 py-3 text-[13px] text-foreground">
            Most of this document changed. Showing the biggest changes. Review the full document
            for the rest.
          </div>
        ) : null}
        {grouped.map((group) => (
          <section key={group.kind} className="space-y-3">
            <h2 className="text-[12.5px] font-semibold text-muted-foreground">{group.heading}</h2>
            <div className="space-y-3">
              {group.items.map((item) => (
                <ChangeCard
                  key={item.id}
                  item={item}
                  fromVersion={summary.fromVersionNumber}
                  toVersion={summary.toVersionNumber}
                />
              ))}
            </div>
          </section>
        ))}
        {!showAll && summary.changes.length > 10 ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setShowAll(true)}>
            Show all {summary.changes.length} changes
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">
          {formatDisplayName(summary.documentTitle)}
        </p>
        <h1 className="font-serif text-[26px] font-medium tracking-[-0.02em] text-foreground">
          What changed in version {summary.toVersionNumber}
        </h1>
        <p className="text-[13px] text-muted-foreground">
          Compared with version {summary.fromVersionNumber}
        </p>
      </div>

      {summaryContent}

      <section className="space-y-4 border-t border-border pt-6">
        <h2 className="text-[15px] font-semibold text-foreground">Answers affected</h2>

        {totalAffected === 0 ? (
          <p className="rounded-[14px] border border-border bg-card px-4 py-4 text-[13px] text-muted-foreground">
            None of your earlier answers used this document.
          </p>
        ) : (
          <div className="space-y-4">
            {answersAffected.changed.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Badge variant="warn">
                    <AlertTriangle className="size-3" />
                    Passage changed
                  </Badge>
                </div>
                <div className="overflow-hidden rounded-[14px] border border-border bg-card">
                  <div className="divide-y divide-border">
                    {answersAffected.changed.map((ans) => (
                      <AffectedAnswerRow key={ans.messageId} item={ans} />
                    ))}
                  </div>
                </div>
              </div>
            ) : null}

            {answersAffected.unchanged.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Badge variant="outline">
                    <Check className="size-3 text-verified" />
                    Passage unchanged
                  </Badge>
                </div>
                <div className="overflow-hidden rounded-[14px] border border-border bg-card">
                  <div className="divide-y divide-border">
                    {answersAffected.unchanged.map((ans) => (
                      <AffectedAnswerRow key={ans.messageId} item={ans} />
                    ))}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
