"use client";

import { useMemo, useState } from "react";
import { AnswerComparePanel, OutdatedBanner } from "@/components/chat/AnswerCompare";
import { AnswerFooter } from "@/components/chat/AnswerFooter";
import { AnswerMarkdown } from "@/components/chat/AnswerMarkdown";
import { AnswerStateNotice } from "@/components/chat/AnswerStateNotice";
import { AnswerSummary } from "@/components/chat/AnswerSummary";
import { toDisplayContent } from "@/components/chat/answerText";
import { CoverageReceipt, ListHint } from "@/components/chat/FindAllNotes";
import { MobileInlinePreview } from "@/components/chat/MobileInlinePreview";
import { VerificationDetails } from "@/components/chat/VerificationDetails";
import type { CitationDto, FlaggedNumberItem, MessageDto } from "@/lib/types";

interface AssistantMessageProps {
  message: MessageDto;
  earlierMessage?: MessageDto | null;
  activeCitationId: string | null;
  onSelectCitation: (citation: CitationDto) => void;
  inlinePreviewCitation?: CitationDto | null;
  onCloseInlinePreview?: () => void;
  onOpenPdf?: (citation: CitationDto) => void;
  onReask?: () => void;
  reasking?: boolean;
  onRetry?: () => void;
  /** Set only where the "Search every passage" hint should show (latest answer, F3). */
  onFindAll?: () => void;
}

export function AssistantMessage({
  message,
  earlierMessage = null,
  activeCitationId,
  onSelectCitation,
  inlinePreviewCitation = null,
  onCloseInlinePreview,
  onOpenPdf,
  onReask,
  reasking = false,
  onRetry,
  onFindAll,
}: AssistantMessageProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);

  const citationByMarker = useMemo(() => {
    const map = new Map<number, CitationDto>();
    for (const citation of message.citations) {
      map.set(citation.marker, citation);
    }
    return map;
  }, [message.citations]);

  const unambiguousByRaw = useMemo(() => {
    const map = new Map<string, FlaggedNumberItem>();
    for (const item of message.verification?.items ?? []) {
      if (item.unambiguous && !map.has(item.raw)) {
        map.set(item.raw, item);
      }
    }
    return map;
  }, [message.verification]);

  const displayContent = useMemo(() => toDisplayContent(message.content), [message.content]);

  if (message.status === "REDACTED" || message.status === "ERROR" || message.status === "NOT_FOUND") {
    return (
      <AnswerStateNotice
        message={message}
        reasking={reasking}
        onRetry={onRetry}
        onFindAll={onFindAll}
      />
    );
  }

  const verification = message.verification;
  const { reaskedVersion, earlierVersion } = comparedVersions(message, earlierMessage);

  return (
    <div className="studio-view min-w-0 space-y-2">
      {message.reaskedFromMessageId ? (
        <p className="text-xs font-medium text-verified">
          {reaskedVersion ? `Updated for version ${reaskedVersion}` : "Updated for the latest version"}
        </p>
      ) : null}

      {message.coverage ? null : <AnswerSummary message={message} />}

      <AnswerMarkdown
        content={displayContent}
        citationByMarker={citationByMarker}
        activeCitationId={activeCitationId}
        onSelectCitation={onSelectCitation}
        unambiguousByRaw={unambiguousByRaw}
      />

      {message.coverage ? <CoverageReceipt coverage={message.coverage} /> : null}
      {message.listHint && onFindAll ? <ListHint onFindAll={onFindAll} disabled={reasking} /> : null}

      {compareOpen && earlierMessage ? (
        <AnswerComparePanel
          earlier={earlierMessage}
          newer={message}
          olderVersion={earlierVersion}
          newerVersion={reaskedVersion}
        />
      ) : null}

      <OutdatedNotice message={message} reasking={reasking} onReask={onReask} />
      {message.notice ? <p className="text-xs text-muted-foreground">{message.notice}</p> : null}

      <AnswerFooter
        message={message}
        copyText={displayContent}
        onSelectCitation={onSelectCitation}
        detailsOpen={detailsOpen}
        onToggleDetails={() => setDetailsOpen((o) => !o)}
        canCompare={Boolean(message.reaskedFromMessageId && earlierMessage)}
        compareOpen={compareOpen}
        onToggleCompare={() => setCompareOpen((v) => !v)}
      />

      {detailsOpen && verification && verification.items.length > 0 ? (
        <VerificationDetails
          items={verification.items}
          citationByMarker={citationByMarker}
          onSelectCitation={onSelectCitation}
        />
      ) : null}

      {inlinePreviewCitation ? (
        <MobileInlinePreview
          citation={inlinePreviewCitation}
          onClose={onCloseInlinePreview}
          onOpenPdf={onOpenPdf}
        />
      ) : null}
    </div>
  );
}

// Which versions an updated answer and the one it replaces were written against.
function comparedVersions(message: MessageDto, earlierMessage: MessageDto | null) {
  const reaskedVersions = message.citations
    .map((c) => c.versionNumber)
    .filter((v): v is number => v !== null);
  const reaskedVersion =
    reaskedVersions.length > 0
      ? Math.max(...reaskedVersions)
      : (earlierMessage?.outdatedInfo?.newVersionNumber ?? null);
  const earlierVersion = earlierMessage?.outdatedInfo?.oldVersionNumber ?? null;
  return { reaskedVersion, earlierVersion };
}

function OutdatedNotice({
  message,
  reasking,
  onReask,
}: {
  message: MessageDto;
  reasking: boolean;
  onReask?: () => void;
}) {
  const outdated = message.outdatedInfo;
  const outdatedPending = Boolean(outdated && outdated.reaskedVersionNumber === null);

  return (
    <>
      {outdated && outdatedPending ? (
        <OutdatedBanner info={outdated} busy={reasking} onReask={onReask} />
      ) : null}
      {outdated && !outdatedPending ? (
        <p className="text-xs text-muted-foreground">
          There&apos;s an updated answer for version {outdated.reaskedVersionNumber} below.
        </p>
      ) : null}
    </>
  );
}
