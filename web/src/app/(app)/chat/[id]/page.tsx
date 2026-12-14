"use client";

import dynamic from "next/dynamic";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ChatInput } from "@/components/chat/ChatInput";
import { MessageList } from "@/components/chat/MessageList";
import { ScopeSelector } from "@/components/chat/ScopeSelector";
import { SourcePanel } from "@/components/chat/SourcePanel";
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
import { streamChatQuestion } from "@/lib/stream";
import type { CitationDto, ConversationDto, MessageDto } from "@/lib/types";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

export default function ChatDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get("q");
  const autoSentRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const { tree, allDocuments, refreshTree } = useWorkspace();
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<string | null>(null);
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

  useEffect(() => {
    void loadMessages();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadMessages]);

  const sendQuestion = useCallback(
    async (question: string) => {
      setError(null);
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const tempUserMsg: MessageDto = {
        id: `temp-${Date.now()}`,
        role: "USER",
        content: question,
        status: "COMPLETE",
        notice: null,
        verification: null,
        createdAt: new Date().toISOString(),
        citations: [],
      };
      setMessages((prev) => [...prev, tempUserMsg]);
      setStreamingText("");
      setStreamStatus("Searching your documents…");

      try {
        await streamChatQuestion(
          params.id,
          question,
          {
            onStatus: (payload) => setStreamStatus(payload.text),
            onToken: (text) => setStreamingText((prev) => `${prev ?? ""}${text}`),
            onFinal: (payload) => {
              setStreamingText(null);
              setStreamStatus(null);
              const finalMessage: MessageDto = {
                id: payload.messageId,
                role: "ASSISTANT",
                content: payload.content,
                status: payload.status,
                notice: payload.notice ?? null,
                verification: payload.verification ?? null,
                createdAt: new Date().toISOString(),
                citations: payload.citations,
              };
              setMessages((prev) => [...prev, finalMessage]);
              void refreshTree();
            },
            onError: (msg) => {
              setStreamingText(null);
              setStreamStatus(null);
              setError(msg);
              void loadMessages();
            },
          },
          controller.signal,
        );
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          setStreamingText(null);
          setStreamStatus(null);
          toast.info("Generation stopped");
          return;
        }
        setStreamingText(null);
        setStreamStatus(null);
        setError(err instanceof ApiError ? err.message : "Failed to send message.");
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [loadMessages, params.id, refreshTree],
  );

  function handleStop() {
    abortControllerRef.current?.abort();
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
      await apiPatch<ConversationDto>(`/conversations/${params.id}`, next);
      await refreshTree();
      toast.success("Chat scope updated");
    },
    [params.id, refreshTree],
  );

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
      activeConversation ? (
        <ScopeSelector
          documents={allDocuments}
          selectedIds={activeConversation.scopeDocumentIds}
          folderId={activeConversation.folderId}
          folderName={activeConversation.folderName}
          disabled={streamingText !== null}
          onChangeScope={handleChangeScope}
        />
      ) : null,
    [activeConversation, allDocuments, handleChangeScope, streamingText],
  );

  usePageHeader(breadcrumbs, headerActions);

  const suggestedQuestions = useMemo(() => {
    const scopeIds = activeConversation?.scopeDocumentIds ?? [];
    const folderId = activeConversation?.folderId ?? null;
    return allDocuments
      .filter((d) => {
        if (scopeIds.length > 0) return scopeIds.includes(d.id);
        if (folderId) return d.folderId === folderId;
        return true;
      })
      .flatMap((d) => d.suggestedQuestions)
      .slice(0, 4);
  }, [activeConversation?.folderId, activeConversation?.scopeDocumentIds, allDocuments]);

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 py-8">
        <Skeleton className="ml-auto h-10 w-64 rounded-lg" />
        <Skeleton className="h-28 w-full rounded-lg" />
      </div>
    );
  }

  return (
    <div className="-mx-4 -my-6 flex h-[calc(100vh-3.5rem)] flex-col lg:-mx-8">
      {error ? (
        <div className="mx-auto w-full max-w-3xl px-4 pt-3">
          <ErrorBanner message={error} onRetry={() => void loadMessages()} />
        </div>
      ) : null}

      <MessageList
        messages={messages}
        streamingText={streamingText}
        streamStatus={streamStatus}
        activeCitationId={selectedCitation?.id ?? null}
        onSelectCitation={(c) => setSelectedCitation(c)}
        suggestedQuestions={suggestedQuestions}
        onPickQuestion={(q) => void sendQuestion(q)}
        onRetryQuestion={(q) => void sendQuestion(q)}
      />

      <ChatInput
        streaming={streamingText !== null}
        onSend={sendQuestion}
        onStop={handleStop}
      />

      <SourcePanel
        citation={selectedCitation}
        onClose={() => setSelectedCitation(null)}
        onOpenPdf={(citation) => {
          if (citation.documentId && citation.versionId) {
            setSelectedCitation(null);
            setPdfModal({
              documentId: citation.documentId,
              versionId: citation.versionId,
              page: citation.pageStart ?? 1,
              pageEnd: citation.pageEnd,
              highlightText: citation.supportingText,
              title: citation.documentTitle ?? "Document",
            });
          }
        }}
      />

      <Dialog open={pdfModal !== null} onOpenChange={(open) => !open && setPdfModal(null)}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>{pdfModal?.title ?? "Document Preview"}</DialogTitle>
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
