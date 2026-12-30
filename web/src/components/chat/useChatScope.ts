import { useCallback, useState } from "react";
import { toast } from "sonner";
import { ApiError, apiPatch } from "@/lib/api";
import type { ConversationDto, DocumentListDto } from "@/lib/types";

interface ChatScopeOptions {
  conversationId: string;
  conversation: Pick<ConversationDto, "scopeDocumentIds" | "folderId"> | null;
  documents: DocumentListDto[];
  refreshTree: () => unknown;
}

export function useChatScope({
  conversationId,
  conversation,
  documents,
  refreshTree,
}: ChatScopeOptions) {
  const [scopeBusy, setScopeBusy] = useState(false);

  const handleChangeScope = useCallback(
    async (next: { scopeDocumentIds: string[]; folderId: string | null }) => {
      setScopeBusy(true);
      try {
        await apiPatch<ConversationDto>(`/conversations/${conversationId}`, next);
        await refreshTree();
        toast.success("Chat scope updated");
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Failed to update scope.");
      } finally {
        setScopeBusy(false);
      }
    },
    [conversationId, refreshTree],
  );

  const handleToggleScopeDoc = useCallback(
    (docId: string) => {
      if (!conversation) return;
      const readyIds = documents.filter((d) => d.currentVersion !== null).map((d) => d.id);
      const isAll = conversation.scopeDocumentIds.length === 0 && !conversation.folderId;
      const currentSet = new Set(
        isAll
          ? readyIds
          : conversation.scopeDocumentIds.length > 0
            ? conversation.scopeDocumentIds
            : documents
                .filter((d) => d.currentVersion !== null && d.folderId === conversation.folderId)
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
    [conversation, documents, handleChangeScope],
  );

  return { scopeBusy, handleChangeScope, handleToggleScopeDoc };
}
