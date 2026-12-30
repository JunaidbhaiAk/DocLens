"use client";

import { useState } from "react";
import { InspectorChecksTab } from "@/components/chat/InspectorChecksTab";
import { InspectorHeader, type InspectorTab } from "@/components/chat/InspectorHeader";
import { InspectorScopeTab } from "@/components/chat/InspectorScopeTab";
import { InspectorSourcesTab } from "@/components/chat/InspectorSourcesTab";
import { summarizeScope } from "@/components/chat/scopeSummary";
import { uniqueSources } from "@/components/chat/sourceLabels";
import { VersionUpdateNotice } from "@/components/chat/VersionUpdateNotice";
import type { CitationDto, DocumentListDto, VerificationSummary } from "@/lib/types";

export function DesktopProofPane({
  allCitations,
  activeCitation,
  onSelectCitation,
  onOpenPdf,
  documents = [],
  selectedScopeIds = [],
  scopeFolderId = null,
  onToggleScopeDoc,
  onResetScope,
  scopeBusy = false,
  outdatedCount = 0,
  latestVerification = null,
  onJumpOutdated,
}: {
  allCitations: CitationDto[];
  activeCitation: CitationDto | null;
  onSelectCitation: (citation: CitationDto) => void;
  onOpenPdf: (citation: CitationDto) => void;
  documents?: DocumentListDto[];
  selectedScopeIds?: string[];
  scopeFolderId?: string | null;
  onToggleScopeDoc?: (docId: string) => void;
  onResetScope?: () => void;
  scopeBusy?: boolean;
  outdatedCount?: number;
  latestVerification?: VerificationSummary | null;
  onJumpOutdated?: () => void;
}) {
  const [tab, setTab] = useState<InspectorTab>("sources");
  const [suggestionDismissed, setSuggestionDismissed] = useState(false);

  // Every answer numbers its sources from [1], so markers repeat across a chat. Label pane chips by
  // document and page instead, and merge citations that point at the same passage.
  const sources = uniqueSources(allCitations);
  const { readyDocs, processingDocs, isAllScope, activeScopeCount, isDocInScope } = summarizeScope(
    documents,
    selectedScopeIds,
    scopeFolderId,
  );

  return (
    <aside
      aria-label="Chat context inspector"
      className="hidden h-full w-[clamp(360px,33vw,520px)] shrink-0 flex-col border-l border-border bg-surface-subtle xl:flex"
    >
      <InspectorHeader
        tab={tab}
        onSelectTab={setTab}
        sourceCount={sources.length}
        activeScopeCount={activeScopeCount}
      />

      <div key={tab} className="studio-view min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {tab === "sources" ? (
          <InspectorSourcesTab
            sources={sources}
            activeCitation={activeCitation}
            onSelectCitation={onSelectCitation}
            onOpenPdf={onOpenPdf}
          />
        ) : null}

        {tab === "scope" ? (
          <InspectorScopeTab
            readyDocs={readyDocs}
            isAllScope={isAllScope}
            isDocInScope={isDocInScope}
            onToggleScopeDoc={onToggleScopeDoc}
            onResetScope={onResetScope}
            scopeBusy={scopeBusy}
          />
        ) : null}

        {tab === "checks" ? (
          <InspectorChecksTab
            latestVerification={latestVerification}
            outdatedCount={outdatedCount}
            sourceCount={sources.length}
          />
        ) : null}
      </div>

      {outdatedCount > 0 && !suggestionDismissed ? (
        <VersionUpdateNotice
          outdatedCount={outdatedCount}
          onDismiss={() => setSuggestionDismissed(true)}
          onJumpOutdated={onJumpOutdated}
        />
      ) : null}

      <div className="border-t border-border px-4 py-2.5 font-mono text-[11px] tabular-nums text-muted-foreground">
        {readyDocs.length} ready
        {processingDocs.length > 0 ? ` · ${processingDocs.length} processing` : ""}
      </div>
    </aside>
  );
}
