"use client";

import dynamic from "next/dynamic";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatInput } from "@/components/chat/ChatInput";
import { ConversationList } from "@/components/chat/ConversationList";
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
import { Spinner } from "@/components/ui/Spinner";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { streamChatQuestion } from "@/lib/stream";
import type { CitationDto, ConversationDto, DocumentListDto, MessageDto } from "@/lib/types";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

export default function ChatDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get("q");
  const autoSentRef = useRef(false);

  const [conversations, setConversations] = useState<ConversationDto[]>([]);
  const [documents, setDocuments] = useState<DocumentListDto[]>([]);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [selectedCitation, setSelectedCitation] = useState<CitationDto | null>(null);
  const [pdfModal, setPdfModal] = useState<{
    documentId: string;
    versionId: string;
    page: number;
    title: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const activeConversation = conversations.find((c) => c.id === params.id) ?? null;

  const loadWorkspace = useCallback(async () => {
    try {
      const [convData, docData, msgData] = await Promise.all([
        apiGet<{ conversations: ConversationDto[] }>("/conversations"),
        apiGet<{ documents: DocumentListDto[] }>("/documents"),
        apiGet<{ messages: MessageDto[] }>(`/conversations/${params.id}/messages`),
      ]);
      setConversations(convData.conversations);
      setDocuments(docData.documents);
      setMessages(msgData.messages);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        return;
      }
      setError(err instanceof ApiError ? err.message : "Failed to load conversation.");
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const sendQuestion = useCallback(
    async (question: string) => {
      setError(null);
      const tempUserMsg: MessageDto = {
        id: `temp-${Date.now()}`,
        role: "USER",
        content: question,
        status: "COMPLETE",
        notice: null,
        createdAt: new Date().toISOString(),
        citations: [],
      };
      setMessages((prev) => [...prev, tempUserMsg]);
      setStreamingText("");

      try {
        await streamChatQuestion(params.id, question, {
          onToken: (text) => {
            setStreamingText((prev) => `${prev ?? ""}${text}`);
          },
          onFinal: (payload) => {
            setStreamingText(null);
            const finalMessage: MessageDto = {
              id: payload.messageId,
              role: "ASSISTANT",
              content: payload.content,
              status: payload.status,
              notice: payload.notice ?? null,
              createdAt: new Date().toISOString(),
              citations: payload.citations,
            };
            setMessages((prev) => [...prev, finalMessage]);
            if (payload.citations[0]) {
              setSelectedCitation(payload.citations[0]);
            }
          },
          onError: (msg) => {
            setStreamingText(null);
            setMessages((prev) => [
              ...prev,
              {
                id: `err-${Date.now()}`,
                role: "ASSISTANT",
                content: msg,
                status: "ERROR",
                notice: null,
                createdAt: new Date().toISOString(),
                citations: [],
              },
            ]);
          },
        });
        const convData = await apiGet<{ conversations: ConversationDto[] }>("/conversations");
        setConversations(convData.conversations);
      } catch (err) {
        setStreamingText(null);
        setError(err instanceof ApiError ? err.message : "Failed to send question.");
      }
    },
    [params.id],
  );

  useEffect(() => {
    if (!loading && initialQuery && !autoSentRef.current && messages.length === 0) {
      autoSentRef.current = true;
      router.replace(`/chat/${params.id}`);
      void sendQuestion(initialQuery);
    }
  }, [loading, initialQuery, messages.length, params.id, router, sendQuestion]);

  async function handleCreate() {
    const created = await apiPost<ConversationDto>("/conversations", { scopeDocumentIds: [] });
    router.push(`/chat/${created.id}`);
  }

  async function handleRename(id: string, title: string) {
    await apiPatch<ConversationDto>(`/conversations/${id}`, { title });
    await loadWorkspace();
  }

  async function handleDelete(id: string) {
    await apiDelete<void>(`/conversations/${id}`);
    if (id === params.id) {
      router.push("/chat");
    } else {
      await loadWorkspace();
    }
  }

  async function handleScopeChange(nextIds: string[]) {
    const updated = await apiPatch<ConversationDto>(`/conversations/${params.id}`, {
      scopeDocumentIds: nextIds,
    });
    setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  }

  if (loading) {
    return <Spinner label="Loading conversation..." />;
  }

  const activeScope = activeConversation?.scopeDocumentIds ?? [];
  const suggestedQuestions = documents
    .filter((d) => activeScope.length === 0 || activeScope.includes(d.id))
    .flatMap((d) => d.suggestedQuestions)
    .slice(0, 5);

  return (
    <div className="flex h-[calc(100vh-8rem)] flex-col overflow-hidden rounded-lg border bg-background md:flex-row">
      <ConversationList
        conversations={conversations}
        activeId={params.id}
        onCreate={handleCreate}
        onRename={handleRename}
        onDelete={handleDelete}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <ScopeSelector
          documents={documents}
          selectedIds={activeScope}
          disabled={streamingText !== null}
          onChangeScope={handleScopeChange}
        />

        {error ? (
          <div className="mx-4 mt-3">
            <ErrorBanner message={error} onRetry={() => void loadWorkspace()} />
          </div>
        ) : null}

        <MessageList
          messages={messages}
          streamingText={streamingText}
          activeCitationId={selectedCitation?.id ?? null}
          onSelectCitation={(c) => setSelectedCitation(c)}
          suggestedQuestions={suggestedQuestions}
          onPickQuestion={(q) => void sendQuestion(q)}
        />

        <ChatInput disabled={streamingText !== null} onSend={sendQuestion} />
      </div>

      <SourcePanel
        citation={selectedCitation}
        onOpenPdf={(citation) => {
          if (citation.documentId && citation.versionId) {
            setPdfModal({
              documentId: citation.documentId,
              versionId: citation.versionId,
              page: citation.pageStart ?? 1,
              title: citation.documentTitle ?? "Document",
            });
          }
        }}
      />

      <Dialog open={pdfModal !== null} onOpenChange={(o) => !o && setPdfModal(null)}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>{pdfModal?.title}</DialogTitle>
          </DialogHeader>
          {pdfModal ? (
            <PdfViewer
              documentId={pdfModal.documentId}
              versionId={pdfModal.versionId}
              initialPage={pdfModal.page}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
