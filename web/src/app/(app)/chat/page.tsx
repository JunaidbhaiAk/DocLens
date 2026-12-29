"use client";

import { MessageSquarePlus, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ScopeSelector } from "@/components/chat/ScopeSelector";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/EmptyState";
import { FileIcon } from "@/components/ui/FileIcon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageHeader, useWorkspace } from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiDelete, apiPatch, apiPost } from "@/lib/api";
import { formatRelativeDate } from "@/lib/format";
import type { ConversationDto } from "@/lib/types";

export default function ChatIndexPage() {
  const router = useRouter();
  const { tree, allDocuments, loading, refreshTree } = useWorkspace();
  const [scopeIds, setScopeIds] = useState<string[]>([]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ id: string; title: string } | null>(null);
  const [savingRename, setSavingRename] = useState(false);

  const folderName = useMemo(() => {
    if (!folderId || !tree) return null;
    const find = (nodes: typeof tree.folders): string | null => {
      for (const n of nodes) {
        if (n.id === folderId) return n.name;
        const hit = find(n.children);
        if (hit) return hit;
      }
      return null;
    };
    return find(tree.folders);
  }, [folderId, tree]);

  async function handleNewChat() {
    setCreating(true);
    try {
      const created = await apiPost<ConversationDto>("/conversations", {
        scopeDocumentIds: folderId ? [] : scopeIds,
        folderId,
      });
      await refreshTree();
      router.push(`/chat/${created.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to start chat.");
      setCreating(false);
    }
  }

  const headerActions = useMemo(
    () => (
      <div className="flex items-center gap-2">
        <ScopeSelector
          documents={allDocuments}
          selectedIds={scopeIds}
          folderId={folderId}
          folderName={folderName}
          disabled={creating}
          onChangeScope={(next) => {
            setScopeIds(next.scopeDocumentIds);
            setFolderId(next.folderId);
          }}
        />
        <Button variant="brand" size="sm" disabled={creating} onClick={() => void handleNewChat()}>
          <MessageSquarePlus className="size-3.5" />
          New question
        </Button>
      </div>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allDocuments, creating, folderId, folderName, scopeIds],
  );

  usePageHeader([{ label: "Home", href: "/home" }, { label: "Chats" }], headerActions);

  async function handleSaveRename() {
    if (!renameTarget || !renameTarget.title.trim()) return;
    setSavingRename(true);
    try {
      await apiPatch(`/conversations/${renameTarget.id}`, { title: renameTarget.title.trim() });
      toast.success("Chat renamed");
      setRenameTarget(null);
      await refreshTree();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to rename chat.");
    } finally {
      setSavingRename(false);
    }
  }

  async function handleDeleteChat(id: string) {
    try {
      await apiDelete(`/conversations/${id}`);
      toast.success("Chat deleted");
      await refreshTree();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to delete chat.");
    }
  }

  const conversations = tree?.conversations ?? [];

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex items-baseline justify-between">
        <h1 className="font-serif text-[26px] font-medium tracking-[-0.02em]">Chats</h1>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {conversations.length} {conversations.length === 1 ? "thread" : "threads"}
        </span>
      </div>

      {loading ? (
        <div className="space-y-1.5 rounded-lg border border-border p-3">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : conversations.length === 0 ? (
        <EmptyState
          title="Ask your first question"
          actionLabel="New question"
          actionVariant="outline"
          onAction={() => void handleNewChat()}
        />
      ) : (
        <div className="overflow-hidden rounded-[14px] border border-border bg-card">
          <div className="divide-y divide-border">
            {conversations.map((conv) => (
              <div
                key={conv.id}
                className="group flex h-11 items-center gap-3 px-3.5 text-[13px] transition-colors duration-[120ms] hover:bg-accent"
              >
                <Link
                  href={`/chat/${conv.id}`}
                  className="flex min-w-0 flex-1 items-center gap-2.5"
                >
                  <FileIcon type="chat" />
                  <span className="truncate font-medium text-foreground">
                    {conv.title ?? "Untitled chat"}
                  </span>
                  {conv.hasOutdatedAnswers ? (
                    <span
                      role="img"
                      aria-label="Has outdated answers"
                      title="Has outdated answers"
                      className="size-2 shrink-0 rounded-full bg-warn"
                    />
                  ) : null}
                </Link>

                <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                  {conv.folderName ??
                    (conv.scopeDocumentIds.length > 0
                      ? `${conv.scopeDocumentIds.length} docs`
                      : "All")}
                </span>

                <span className="hidden w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground md:block">
                  {formatRelativeDate(conv.updatedAt)}
                </span>

                <div className="flex w-7 shrink-0 items-center justify-end">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={`Actions for ${conv.title ?? "chat"}`}
                        className="flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-[120ms] hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                      >
                        <MoreHorizontal className="size-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() =>
                          setRenameTarget({ id: conv.id, title: conv.title ?? "" })
                        }
                      >
                        Rename
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => void handleDeleteChat(conv.id)}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <Dialog open={renameTarget !== null} onOpenChange={(open) => !open && setRenameTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename chat</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="rename-chat-title">Title</Label>
            <Input
              id="rename-chat-title"
              autoFocus
              value={renameTarget?.title ?? ""}
              onChange={(e) =>
                setRenameTarget((prev) => (prev ? { ...prev, title: e.target.value } : null))
              }
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRenameTarget(null)}
              disabled={savingRename}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={savingRename || !renameTarget?.title.trim()}
              onClick={() => void handleSaveRename()}
            >
              {savingRename ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
