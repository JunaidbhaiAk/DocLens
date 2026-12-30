import { AlertTriangle, Check } from "lucide-react";
import type { VerificationSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

interface InspectorChecksTabProps {
  latestVerification: VerificationSummary | null;
  outdatedCount: number;
  sourceCount: number;
}

export function InspectorChecksTab({
  latestVerification,
  outdatedCount,
  sourceCount,
}: InspectorChecksTabProps) {
  const hasMismatch = Boolean(
    latestVerification &&
      (latestVerification.unverifiedCount > 0 || latestVerification.badCalculations > 0),
  );

  return (
    <div className="space-y-3">
      <div className="rounded-[12px] border border-border bg-card p-3.5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          Answer verification
        </p>
        <dl className="mt-2.5 divide-y divide-border text-[13px]">
          <div className="flex items-center justify-between py-2">
            <dt className="text-muted-foreground">Citations checked</dt>
            <dd className="inline-flex items-center gap-1 font-medium text-verified">
              <Check className="size-3.5" aria-hidden="true" />
              Server-side
            </dd>
          </div>
          <div className="flex items-center justify-between py-2">
            <dt className="text-muted-foreground">Latest numbers</dt>
            <dd
              className={cn(
                "font-mono text-xs font-medium tabular-nums",
                hasMismatch ? "text-warn" : "text-verified",
              )}
            >
              {latestVerification && latestVerification.totalNumbers > 0
                ? `${latestVerification.totalNumbers - latestVerification.unverifiedCount}/${latestVerification.totalNumbers} matched`
                : "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between py-2">
            <dt className="text-muted-foreground">Outdated replies</dt>
            <dd
              className={cn(
                "font-mono text-xs font-medium tabular-nums",
                outdatedCount > 0 ? "text-warn" : "text-foreground",
              )}
            >
              {outdatedCount}
            </dd>
          </div>
          <div className="flex items-center justify-between py-2">
            <dt className="text-muted-foreground">Unique sources cited</dt>
            <dd className="font-mono text-xs tabular-nums text-foreground">
              {sourceCount}
            </dd>
          </div>
        </dl>
      </div>

      {latestVerification && hasMismatch ? (
        <div className="flex items-start gap-2 rounded-[12px] border border-warn/30 bg-warn-soft/55 p-3 text-xs text-warn">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {latestVerification.unverifiedCount} unverified number(s) and{" "}
            {latestVerification.badCalculations} calculation mismatch(es) in the latest reply.
          </span>
        </div>
      ) : null}
    </div>
  );
}
