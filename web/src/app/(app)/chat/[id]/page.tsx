"use client";

import dynamic from "next/dynamic";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ChatInput } from "@/components/chat/ChatInput";
import { MessageList } from "@/components/chat/MessageList";
import { ScopeSelector } from "@/components/chat/ScopeSelector";
import { DesktopProofPane, SourcePanel } from "@/components/chat/SourcePanel";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type BreadcrumbItem,
  usePageHeader,
  useWorkspace,
} from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiGet, apiPatch } from "@/lib/api";
import { formatDisplayName } from "@/lib/format";
import { resumeChatStream, stopChatStream, streamChatQuestion } from "@/lib/stream";
import type {
  ActiveStreamDto,
  CitationDto,
  ConversationDto,
  MessageDto,
  SseFinalPayload,
  SseStatusPayload,
} from "@/lib/types";

const RECONNECT_DELAYS_MS = [500, 1000, 2000] as const;

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

type ViewportMode = "mobile" | "tablet" | "desktop";

function useViewportMode(): ViewportMode {
  const [mode, setMode] = useState<ViewportMode>("desktop");

  useEffect(() => {
    const update = () => {
      if (window.innerWidth >= 1280) {
        setMode("desktop");
      } else if (window.innerWidth >= 768) {
        setMode("tablet");
      } else {
        setMode("mobile");
      }
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return mode;
}

export default function ChatDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get("q");
  const autoSentRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeStreamIdRef = useRef<string | null>(null);
  const receivedCharsRef = useRef(0);
  const receivedStagesRef = useRef(0);
  const stopRequestedRef = useRef(false);
  const unmountedRef = useRef(false);
  const viewportMode = useViewportMode();

  const { tree, allDocuments, refreshTree } = useWorkspace();
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [streamSteps, setStreamSteps] = useState<SseStatusPayload[]>([]);
  const [stopping, setStopping] = useState(false);
  const [selectedCitation, setSelectedCitation] = useState<CitationDto | null>(null);
  const [pdfModal, setPdfModal] = useState<{
    documentId: string;
    versionId: string;
    page: number;
    pageEnd: number | null;
    highlightText: string | null;
    title: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scopeBusy, setScopeBusy] = useState(false);

  const activeConversation = useMemo(
    () => tree?.conversations.find((c) => c.id === params.id) ?? null,
    [params.id, tree?.conversations],
  );

  const loadMessages = useCallback(async () => {
    try {
      const msgData = await apiGet<{ messages: MessageDto[] }>(
        `/conversations/${params.id}/messages`,
      );
      setMessages(msgData.messages);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setError(err instanceof ApiError ? err.message : "Failed to load conversation.");
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  const clearStreamState = useCallback(() => {
    activeStreamIdRef.current = null;
    receivedCharsRef.current = 0;
    receivedStagesRef.current = 0;
    setStreamingText(null);
    setStreamSteps([]);
    setStopping(false);
  }, []);

  const buildStreamHandlers = useCallback(
    (reaskMessageId?: string) => ({
      onStream: (payload: { streamId: string; seq: number }) => {
        activeStreamIdRef.current = payload.streamId;
      },
      onStatus: (payload: SseStatusPayload) => {
        receivedStagesRef.current += 1;
        setStreamSteps((prev) => [...prev, payload]);
      },
      onToken: (text: string) => {
        receivedCharsRef.current += text.length;
        setStreamingText((prev) => `${prev ?? ""}${text}`);
      },
      onFinal: (payload: SseFinalPayload) => {
        clearStreamState();
        const finalMessage: MessageDto = {
          id: payload.messageId,
          role: "ASSISTANT",
          content: payload.content,
          status: payload.status,
          notice: payload.notice ?? null,
          verification: payload.verification ?? null,
          coverage: payload.coverage ?? null,
          listHint: payload.listHint ?? false,
          reaskedFromMessageId: payload.reaskedFromMessageId ?? null,
          outdatedInfo: payload.outdatedInfo ?? null,
          createdAt: new Date().toISOString(),
          citations: payload.citations,
        };
        setMessages((prev) => [...prev, finalMessage]);
        if (payload.citations[0]) {
          setSelectedCitation(payload.citations[0]);
        }
        if (reaskMessageId) {
          void loadMessages();
        }
        void refreshTree();
      },
      onStopped: () => {
        clearStreamState();
      },
      onError: (msg: string) => {
        clearStreamState();
        setError(msg);
        void loadMessages();
      },
    }),
    [clearStreamState, loadMessages, refreshTree],
  );

  const followWithReconnect = useCallback(
    async (
      streamId: string,
      controller: AbortController,
      handlers: ReturnType<typeof buildStreamHandlers>,
    ): Promise<boolean> => {
      for (const delayMs of RECONNECT_DELAYS_MS) {
        if (stopRequestedRef.current || unmountedRef.current || controller.signal.aborted) {
          return false;
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (stopRequestedRef.current || unmountedRef.current || controller.signal.aborted) {
          return false;
        }
        try {
          const terminal = await resumeChatStream(
            params.id,
            streamId,
            receivedCharsRef.current,
            receivedStagesRef.current,
            handlers,
            controller.signal,
          );
          if (terminal) {
            return true;
          }
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") {
            return false;
          }
          if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
            clearStreamState();
            if (err.status === 404) {
              void loadMessages();
            }
            return false;
          }
        }
      }
      clearStreamState();
      setError("Lost connection to the answer stream. Refresh to check the saved answer.");
      void loadMessages();
      return false;
    },
    [clearStreamState, loadMessages, params.id],
  );

  useEffect(() => {
    unmountedRef.current = false;
    let cancelled = false;
    void (async () => {
      await loadMessages();
      if (cancelled) return;
      try {
        const active = await apiGet<{ stream: ActiveStreamDto | null }>(
          `/conversations/${params.id}/streams/active`,
        );
        if (cancelled || !active.stream || abortControllerRef.current) return;
        const streamId = active.stream.streamId;
        const controller = new AbortController();
        abortControllerRef.current = controller;
        activeStreamIdRef.current = streamId;
        receivedCharsRef.current = 0;
        receivedStagesRef.current = 0;
        stopRequestedRef.current = false;
        setStreamingText("");
        setStreamSteps([]);
        const handlers = buildStreamHandlers();
        try {
          const terminal = await resumeChatStream(
            params.id,
            streamId,
            0,
            0,
            handlers,
            controller.signal,
          );
          if (!terminal) {
            await followWithReconnect(streamId, controller, handlers);
          }
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") return;
          await followWithReconnect(streamId, controller, handlers);
        } finally {
          if (abortControllerRef.current === controller) {
            abortControllerRef.current = null;
          }
        }
      } catch {
        // Active-stream lookup is additive; messages already loaded.
      }
    })();
    return () => {
      cancelled = true;
      unmountedRef.current = true;
      // Navigating away or reloading must not cancel the server-side answer (TECH-10).
      abortControllerRef.current?.abort();
    };
  }, [buildStreamHandlers, followWithReconnect, loadMessages, params.id]);

  const sendQuestion = useCallback(
    async (question: string, reaskMessageId?: string, findAll = false) => {
      setError(null);
      stopRequestedRef.current = false;
      activeStreamIdRef.current = null;
      receivedCharsRef.current = 0;
      receivedStagesRef.current = 0;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const tempUserMsg: MessageDto = {
        id: `temp-${Date.now()}`,
        role: "USER",
        content: question,
        status: "COMPLETE",
        notice: null,
        verification: null,
        coverage: null,
        listHint: false,
        reaskedFromMessageId: null,
        outdatedInfo: null,
        createdAt: new Date().toISOString(),
        citations: [],
      };
      setMessages((prev) => [...prev, tempUserMsg]);
      setStreamingText("");
      setStreamSteps([]);

      const handlers = buildStreamHandlers(reaskMessageId);
      try {
        const terminal = await streamChatQuestion(
          params.id,
          question,
          handlers,
          controller.signal,
          reaskMessageId,
          findAll,
        );
        if (!terminal && activeStreamIdRef.current) {
          await followWithReconnect(activeStreamIdRef.current, controller, handlers);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          clearStreamState();
          return;
        }
        if (
          activeStreamIdRef.current &&
          !(err instanceof ApiError) &&
          !stopRequestedRef.current &&
          !unmountedRef.current
        ) {
          await followWithReconnect(activeStreamIdRef.current, controller, handlers);
          return;
        }
        clearStreamState();
        setError(err instanceof ApiError ? err.message : "Failed to send message.");
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [buildStreamHandlers, clearStreamState, followWithReconnect, params.id],
  );

  async function handleStop() {
    if (stopping) return;
    stopRequestedRef.current = true;
    setStopping(true);
    const streamId = activeStreamIdRef.current;
    abortControllerRef.current?.abort();
    if (streamId) {
      await stopChatStream(params.id, streamId);
    }
    clearStreamState();
    toast.info("Generation stopped");
  }

  useEffect(() => {
    if (!loading && initialQuery && !autoSentRef.current && messages.length === 0) {
      autoSentRef.current = true;
      router.replace(`/chat/${params.id}`);
      void sendQuestion(initialQuery);
    }
  }, [initialQuery, loading, messages.length, params.id, router, sendQuestion]);

  const handleChangeScope = useCallback(
    async (next: { scopeDocumentIds: string[]; folderId: string | null }) => {
      setScopeBusy(true);
      try {
        await apiPatch<ConversationDto>(`/conversations/${params.id}`, next);
        await refreshTree();
        toast.success("Chat scope updated");
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Failed to update scope.");
      } finally {
        setScopeBusy(false);
      }
    },
    [params.id, refreshTree],
  );

  const handleToggleScopeDoc = useCallback(
    (docId: string) => {
      if (!activeConversation) return;
      const readyIds = allDocuments.filter((d) => d.currentVersion !== null).map((d) => d.id);
      const isAll =
        activeConversation.scopeDocumentIds.length === 0 && !activeConversation.folderId;
      const currentSet = new Set(
        isAll
          ? readyIds
          : activeConversation.scopeDocumentIds.length > 0
            ? activeConversation.scopeDocumentIds
            : allDocuments
                .filter((d) => d.currentVersion !== null && d.folderId === activeConversation.folderId)
                .map((d) => d.id),
      );
      if (currentSet.has(docId)) {
        currentSet.delete(docId);
      } else {
        currentSet.add(docId);
      }
      if (currentSet.size === 0 || currentSet.size === readyIds.length) {
        void handleChangeScope({ scopeDocumentIds: [], folderId: null });
      } else {
        void handleChangeScope({ scopeDocumentIds: Array.from(currentSet), folderId: null });
      }
    },
    [activeConversation, allDocuments, handleChangeScope],
  );

  const outdatedMessages = useMemo(
    () => messages.filter((m) => m.outdatedInfo && m.outdatedInfo.reaskedVersionNumber === null),
    [messages],
  );

  const latestVerification = useMemo(() => {
    const latest = [...messages].reverse().find((m) => m.role === "ASSISTANT" && m.verification);
    return latest?.verification ?? null;
  }, [messages]);

  const handleJumpOutdated = useCallback(() => {
    const first = outdatedMessages[0];
    if (!first) return;
    document.getElementById(`msg-${first.id}`)?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }, [outdatedMessages]);

  const orderedCitationEntries = useMemo(() => {
    const entries: Array<{ messageId: string; citation: CitationDto }> = [];
    for (const msg of messages) {
      if (msg.role === "ASSISTANT") {
        for (const cit of msg.citations) {
          entries.push({ messageId: msg.id, citation: cit });
        }
      }
    }
    return entries;
  }, [messages]);

  const allCitations = useMemo(
    () => orderedCitationEntries.map((entry) => entry.citation),
    [orderedCitationEntries],
  );

  const latestCitation = useMemo(() => {
    const latestMsg = [...messages]
      .reverse()
      .find((m) => m.role === "ASSISTANT" && m.citations.length > 0);
    return latestMsg?.citations[0] ?? null;
  }, [messages]);

  const desktopActiveCitation = selectedCitation ?? latestCitation;

  const selectedMessageId = useMemo(() => {
    if (!selectedCitation) return null;
    return (
      orderedCitationEntries.find((entry) => entry.citation.id === selectedCitation.id)?.messageId ??
      null
    );
  }, [orderedCitationEntries, selectedCitation]);

  useEffect(() => {
    if (orderedCitationEntries.length === 0 || pdfModal !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      if (event.key !== "[" && event.key !== "]") return;
      event.preventDefault();
      const currentId = desktopActiveCitation?.id ?? null;
      const curIdx = currentId
        ? orderedCitationEntries.findIndex((e) => e.citation.id === currentId)
        : -1;
      const delta = event.key === "[" ? -1 : 1;
      const nextIdx =
        curIdx === -1
          ? 0
          : (curIdx + delta + orderedCitationEntries.length) % orderedCitationEntries.length;
      const next = orderedCitationEntries[nextIdx]?.citation;
      if (next) {
        setSelectedCitation(next);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [desktopActiveCitation?.id, orderedCitationEntries, pdfModal]);

  const breadcrumbs = useMemo<BreadcrumbItem[]>(
    () => [
      { label: "Home", href: "/home" },
      { label: "Chats", href: "/chat" },
      { label: activeConversation?.title ?? "Conversation" },
    ],
    [activeConversation?.title],
  );

  const headerActions = useMemo(
    () =>
      orderedCitationEntries.length > 1 ? (
        <span className="hidden items-center gap-1.5 text-xs text-muted-foreground xl:inline-flex">
          <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[11px]">
            [
          </kbd>
          <kbd className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[11px]">
            ]
          </kbd>
          <span>sources</span>
        </span>
      ) : null,
    [orderedCitationEntries.length],
  );

  usePageHeader(breadcrumbs, headerActions);

  const suggestedQuestions = useMemo(() => {
    const scopeIds = activeConversation?.scopeDocumentIds ?? [];
    const folderId = activeConversation?.folderId ?? null;
    const scopedDocs = allDocuments.filter((d) => {
      if (scopeIds.length > 0) return scopeIds.includes(d.id);
      if (folderId) return d.folderId === folderId;
      return true;
    });
    const isSingleDoc = scopeIds.length === 1 && !folderId;
    const watchOutPrompts = isSingleDoc
      ? scopedDocs.flatMap((d) => d.watchOutQuestions).slice(0, 2)
      : [];
    const overviewPrompts = scopedDocs.flatMap((d) => d.suggestedQuestions);
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const q of [...watchOutPrompts, ...overviewPrompts]) {
      const key = q.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      combined.push(q);
      if (combined.length >= 4) break;
    }
    return combined;
  }, [activeConversation?.folderId, activeConversation?.scopeDocumentIds, allDocuments]);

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
    if (citation.documentId && citation.versionId) {
      setPdfModal({
        documentId: citation.documentId,
        versionId: citation.versionId,
        page: citation.pageStart ?? 1,
        pageEnd: citation.pageEnd,
        highlightText: citation.supportingText,
        title: formatDisplayName(citation.documentTitle ?? "Document"),
      });
    }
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
        outdatedCount={outdatedMessages.length}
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

      <Dialog open={pdfModal !== null} onOpenChange={(open) => !open && setPdfModal(null)}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>{pdfModal?.title ?? "Document preview"}</DialogTitle>
          </DialogHeader>
          {pdfModal ? (
            <div className="max-h-[75vh] overflow-y-auto">
              <PdfViewer
                documentId={pdfModal.documentId}
                versionId={pdfModal.versionId}
                initialPage={pdfModal.page}
                pageEnd={pdfModal.pageEnd}
                highlightText={pdfModal.highlightText}
              />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
