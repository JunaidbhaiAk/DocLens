import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

/** Sends the `?q=` question once, into an empty conversation. */
export function useInitialQuestion(
  conversationId: string,
  loading: boolean,
  messageCount: number,
  send: (question: string) => Promise<void>,
) {
  const router = useRouter();
  const initialQuery = useSearchParams().get("q");
  const autoSentRef = useRef(false);

  useEffect(() => {
    if (!loading && initialQuery && !autoSentRef.current && messageCount === 0) {
      autoSentRef.current = true;
      router.replace(`/chat/${conversationId}`);
      void send(initialQuery);
    }
  }, [conversationId, initialQuery, loading, messageCount, router, send]);
}
