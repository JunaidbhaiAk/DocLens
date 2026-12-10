"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ConversationDto } from "@/lib/types";

interface ConversationListProps {
  conversations: ConversationDto[];
  activeId?: string;
  onCreate: () => Promise<void> | void;
  onRename: (id: string, title: string) => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
}

export function ConversationList({
  conversations,
  activeId,
  onCreate,
  onRename,
  onDelete,
}: ConversationListProps) {
  const [creating, setCreating] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ConversationDto | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ConversationDto | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleCreate() {
    setCreating(true);
    try {
      await onCreate();
    } finally {
      setCreating(false);
    }
  }

  async function handleRenameSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renameTarget) {
      return;
    }
    setBusy(true);
    try {
      await onRename(renameTarget.id, renameValue);
      setRenameTarget(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteConfirm() {
    if (!deleteTarget) {
      return;
    }
    setBusy(true);
    try {
      await onDelete(deleteTarget.id);
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="flex w-full flex-col border-b bg-card md:w-64 md:border-b-0 md:border-r">
      <div className="flex items-center justify-between border-b p-3">
        <span className="text-sm font-semibold">Conversations</span>
        <Button type="button" size="sm" disabled={creating} onClick={() => void handleCreate()}>
          {creating ? "..." : "New chat"}
        </Button>
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto p-2">
        {conversations.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">No conversations yet.</p>
        ) : (
          conversations.map((conv) => {
            const isActive = conv.id === activeId;
            return (
              <div
                key={conv.id}
                className={`group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-sm ${
                  isActive ? "bg-muted font-medium" : "hover:bg-muted/50"
                }`}
              >
                <Link href={`/chat/${conv.id}`} className="min-w-0 flex-1 truncate">
                  {conv.title ?? "New conversation"}
                </Link>
                <div className="flex shrink-0 items-center gap-1 opacity-80">
                  <button
                    type="button"
                    aria-label={`Rename ${conv.title ?? "conversation"}`}
                    onClick={() => {
                      setRenameTarget(conv);
                      setRenameValue(conv.title ?? "");
                    }}
                    className="rounded px-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${conv.title ?? "conversation"}`}
                    onClick={() => setDeleteTarget(conv)}
                    className="rounded px-1 text-xs text-muted-foreground hover:text-destructive"
                  >
                    Del
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <Dialog open={renameTarget !== null} onOpenChange={(o) => !o && setRenameTarget(null)}>
        <DialogContent>
          <form onSubmit={handleRenameSubmit}>
            <DialogHeader>
              <DialogTitle>Rename conversation</DialogTitle>
            </DialogHeader>
            <div className="my-4 space-y-2">
              <Label htmlFor="rename-conv-title">Title</Label>
              <Input
                id="rename-conv-title"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                required
                maxLength={120}
                disabled={busy}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete conversation?</DialogTitle>
            <DialogDescription>
              Deletes &ldquo;{deleteTarget?.title ?? "New conversation"}&rdquo; and all of its
              messages.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => void handleDeleteConfirm()}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
