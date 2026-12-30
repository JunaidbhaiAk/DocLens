import { useCallback, useState } from "react";
import { ApiError, apiGet } from "@/lib/api";
import type { MessageDto } from "@/lib/types";

export function useConversationMessages(conversationId: string) {
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMessages = useCallback(async () => {
    try {
      const msgData = await apiGet<{ messages: MessageDto[] }>(
        `/conversations/${conversationId}/messages`,
      );
      setMessages(msgData.messages);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setError(err instanceof ApiError ? err.message : "Failed to load conversation.");
    } finally {
      setLoading(false);
    }
  }, [conversationId]);

  return { messages, setMessages, loading, error, setError, loadMessages };
}
