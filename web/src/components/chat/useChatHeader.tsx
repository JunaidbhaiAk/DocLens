import { useMemo } from "react";
import { type BreadcrumbItem, usePageHeader } from "@/components/workspace/WorkspaceProvider";

export function useChatHeader(title: string | null | undefined, citationCount: number) {
  const breadcrumbs = useMemo<BreadcrumbItem[]>(
    () => [
      { label: "Home", href: "/home" },
      { label: "Chats", href: "/chat" },
      { label: title ?? "Conversation" },
    ],
    [title],
  );

  const headerActions = useMemo(
    () =>
      citationCount > 1 ? (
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
    [citationCount],
  );

  usePageHeader(breadcrumbs, headerActions);
}
