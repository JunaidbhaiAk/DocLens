"use client";

import { useParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { ChatInput } from "@/components/chat/ChatInput";
import { MessageList } from "@/components/chat/MessageList";
import {
  PdfPreviewDialog,
  toPdfPreview,
  type PdfPreview,
} from "@/components/chat/PdfPreviewDialog";
import { ScopeSelector } from "@/components/chat/ScopeSelector";
import { DesktopProofPane, SourcePanel } from "@/components/chat/SourcePanel";
import { suggestQuestions } from "@/components/chat/suggestedQuestions";
import { useAnswerStream } from "@/components/chat/useAnswerStream";
import { useChatHeader } from "@/components/chat/useChatHeader";
import { useChatScope } from "@/components/chat/useChatScope";
import { useCitationNavigation } from "@/components/chat/useCitationNavigation";
import { useConversationMessages } from "@/components/chat/useConversationMessages";
import { useInitialQuestion } from "@/components/chat/useInitialQuestion";
import { useOutdatedAnswers } from "@/components/chat/useOutdatedAnswers";
import { useViewportMode } from "@/components/chat/useViewportMode";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/components/workspace/WorkspaceProvider";
import type { CitationDto } from "@/lib/types";

export default function ChatDetailPage() {
  const params = useParams<{ id: string }>();
  const viewportMode = useViewportMode();
  const { tree, allDocuments, refreshTree } = useWorkspace();
  const [selectedCitation, setSelectedCitation] = useState<CitationDto | null>(null);
  const [pdfModal, setPdfModal] = useState<PdfPreview | null>(null);

  const activeConversation = useMemo(
    () => tree?.conversations.find((c) => c.id === params.id) ?? null,
    [params.id, tree?.conversations],
  );

  const { messages, setMessages, loading, error, setError, loadMessages } =
    useConversationMessages(params.id);
  const { streamingText, streamSteps, stopping, sendQuestion, handleStop } = useAnswerStream({
    conversationId: params.id,
    setMessages,
    setError,
    loadMessages,
    refreshTree,
    onCitation: setSelectedCitation,
  });
  useInitialQuestion(params.id, loading, messages.length, sendQuestion);

  const { scopeBusy, handleChangeScope, handleToggleScopeDoc } = useChatScope({
    conversationId: params.id,
    conversation: activeConversation,
    documents: allDocuments,
    refreshTree,
  });
  const { outdatedCount, latestVerification, handleJumpOutdated } = useOutdatedAnswers(messages);
  const { allCitations, desktopActiveCitation, selectedMessageId } = useCitationNavigation(
    messages,
    selectedCitation,
    setSelectedCitation,
    pdfModal !== null,
  );
  useChatHeader(activeConversation?.title, allCitations.length);

  const suggestedQuestions = useMemo(
    () =>
      suggestQuestions(
        allDocuments,
        activeConversation?.scopeDocumentIds ?? [],
        activeConversation?.folderId ?? null,
      ),
    [activeConversation?.folderId, activeConversation?.scopeDocumentIds, allDocuments],
  );

  const handleSelectCitation = useCallback(
    (citation: CitationDto) => {
      if (viewportMode === "mobile" && selectedCitation?.id === citation.id) {
        setSelectedCitation(null);
        return;
      }
      setSelectedCitation(citation);
    },
    [selectedCitation?.id, viewportMode],
  );

  const openPdfDialog = useCallback((citation: CitationDto) => {
    const preview = toPdfPreview(citation);
    if (preview) setPdfModal(preview);
  }, []);

  if (loading) {
    return (
      <div className="mx-auto max-w-[700px] space-y-4 py-8">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-28 w-full rounded-[14px]" />
      </div>
    );
  }

  return (
    <div className="-mx-4 -my-6 flex h-[calc(100vh-3.5rem)] overflow-hidden lg:-mx-8">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {error ? (
          <div className="mx-auto w-full max-w-[700px] px-4 pt-3">
            <ErrorBanner message={error} onRetry={() => void loadMessages()} />
          </div>
        ) : null}

        <MessageList
          messages={messages}
          streamingText={streamingText}
          streamSteps={streamSteps}
          activeCitationId={
            viewportMode === "desktop"
              ? (desktopActiveCitation?.id ?? null)
              : (selectedCitation?.id ?? null)
          }
          inlinePreviewCitation={viewportMode === "mobile" ? selectedCitation : null}
          inlinePreviewMessageId={viewportMode === "mobile" ? selectedMessageId : null}
          onSelectCitation={handleSelectCitation}
          onCloseInlinePreview={() => setSelectedCitation(null)}
          onOpenPdf={openPdfDialog}
          onReask={(msgId, q) => void sendQuestion(q, msgId)}
          onFindAll={(q) => void sendQuestion(q, undefined, true)}
          suggestedQuestions={suggestedQuestions}
          onPickQuestion={(q) => void sendQuestion(q)}
          onRetryQuestion={(q) => void sendQuestion(q)}
        />

        <ChatInput
          streaming={streamingText !== null}
          stopping={stopping}
          onSend={(question, findAll) => sendQuestion(question, undefined, findAll)}
          onStop={() => void handleStop()}
          scopeSlot={
            activeConversation ? (
              <ScopeSelector
                documents={allDocuments}
                selectedIds={activeConversation.scopeDocumentIds}
                folderId={activeConversation.folderId}
                folderName={activeConversation.folderName}
                disabled={streamingText !== null}
                onChangeScope={handleChangeScope}
              />
            ) : null
          }
        />
      </div>

      <DesktopProofPane
        allCitations={allCitations}
        activeCitation={desktopActiveCitation}
        onSelectCitation={handleSelectCitation}
        onOpenPdf={openPdfDialog}
        documents={allDocuments}
        selectedScopeIds={activeConversation?.scopeDocumentIds ?? []}
        scopeFolderId={activeConversation?.folderId ?? null}
        onToggleScopeDoc={handleToggleScopeDoc}
        onResetScope={() => void handleChangeScope({ scopeDocumentIds: [], folderId: null })}
        scopeBusy={scopeBusy || streamingText !== null}
        outdatedCount={outdatedCount}
        latestVerification={latestVerification}
        onJumpOutdated={handleJumpOutdated}
      />

      <SourcePanel
        citation={viewportMode === "tablet" ? selectedCitation : null}
        onClose={() => setSelectedCitation(null)}
        onOpenPdf={(citation) => {
          setSelectedCitation(null);
          openPdfDialog(citation);
        }}
      />

      <PdfPreviewDialog preview={pdfModal} onClose={() => setPdfModal(null)} />
    </div>
  );
}
