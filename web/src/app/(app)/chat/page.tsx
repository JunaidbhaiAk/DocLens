"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ChatInput } from "@/components/chat/ChatInput";
import { ConversationList } from "@/components/chat/ConversationList";
import { MessageList } from "@/components/chat/MessageList";
import { ScopeSelector } from "@/components/chat/ScopeSelector";
import { SourcePanel } from "@/components/chat/SourcePanel";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Spinner } from "@/components/ui/Spinner";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import type { ConversationDto, DocumentListDto } from "@/lib/types";

export default function ChatHomePage() {
  const router = useRouter();
  const [conversations, setConversations] = useState<ConversationDto[]>([]);
  const [documents, setDocuments] = useState<DocumentListDto[]>([]);
  const [scopeIds, setScopeIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [convData, docData] = await Promise.all([
        apiGet<{ conversations: ConversationDto[] }>("/conversations"),
        apiGet<{ documents: DocumentListDto[] }>("/documents"),
      ]);
      setConversations(convData.conversations);
      setDocuments(docData.documents);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        return;
      }
      setError(err instanceof ApiError ? err.message : "Failed to load chat workspace.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleCreateConversation(question?: string) {
    setSending(true);
    try {
      const created = await apiPost<ConversationDto>("/conversations", {
        scopeDocumentIds: scopeIds,
      });
      const suffix = question ? `?q=${encodeURIComponent(question)}` : "";
      router.push(`/chat/${created.id}${suffix}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to create conversation.");
      setSending(false);
    }
  }

  async function handleRename(id: string, title: string) {
    await apiPatch<ConversationDto>(`/conversations/${id}`, { title });
    await loadData();
  }

  async function handleDelete(id: string) {
    await apiDelete<void>(`/conversations/${id}`);
    await loadData();
  }

  if (loading) {
    return <Spinner label="Loading chat..." />;
  }

  const suggestedQuestions = documents
    .filter((d) => scopeIds.length === 0 || scopeIds.includes(d.id))
    .flatMap((d) => d.suggestedQuestions)
    .slice(0, 5);

  return (
    <div className="flex h-[calc(100vh-8rem)] flex-col overflow-hidden rounded-lg border bg-background md:flex-row">
      <ConversationList
        conversations={conversations}
        onCreate={() => handleCreateConversation()}
        onRename={handleRename}
        onDelete={handleDelete}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <ScopeSelector
          documents={documents}
          selectedIds={scopeIds}
          disabled={sending}
          onChangeScope={(next) => setScopeIds(next)}
        />

        {error ? (
          <div className="mx-4 mt-3">
            <ErrorBanner message={error} onRetry={() => void loadData()} />
          </div>
        ) : null}

        <MessageList
          messages={[]}
          streamingText={null}
          activeCitationId={null}
          onSelectCitation={() => undefined}
          suggestedQuestions={suggestedQuestions}
          onPickQuestion={(q) => void handleCreateConversation(q)}
        />

        <ChatInput disabled={sending} onSend={(q) => handleCreateConversation(q)} />
      </div>

      <SourcePanel citation={null} onOpenPdf={() => undefined} />
    </div>
  );
}
