import { useCallback, useMemo } from "react";
import type { MessageDto } from "@/lib/types";

export function useOutdatedAnswers(messages: MessageDto[]) {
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

  return { outdatedCount: outdatedMessages.length, latestVerification, handleJumpOutdated };
}
