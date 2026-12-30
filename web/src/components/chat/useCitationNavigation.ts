import { useEffect, useMemo } from "react";
import type { CitationDto, MessageDto } from "@/lib/types";

function isTypingTarget(target: HTMLElement | null): boolean {
  return Boolean(
    target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable),
  );
}

/** Citations across the whole chat, and `[` / `]` keyboard stepping through them. */
export function useCitationNavigation(
  messages: MessageDto[],
  selectedCitation: CitationDto | null,
  setSelectedCitation: (citation: CitationDto) => void,
  shortcutsDisabled: boolean,
) {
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
    if (orderedCitationEntries.length === 0 || shortcutsDisabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target as HTMLElement | null)) return;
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
  }, [desktopActiveCitation?.id, orderedCitationEntries, setSelectedCitation, shortcutsDisabled]);

  return { allCitations, desktopActiveCitation, selectedMessageId };
}
