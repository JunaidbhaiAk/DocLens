"use client";

import {
  ArrowRight,
  FolderPlus,
  MessageSquarePlus,
  MoreHorizontal,
  Sparkles,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { StatusBadge } from "@/components/documents/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/EmptyState";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { usePageHeader, useWorkspace } from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiPost } from "@/lib/api";
import type { ConversationDto } from "@/lib/types";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function formatRelativeDate(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export default function HomePage() {
  const router = useRouter();
  const {
    user,
    tree,
    allDocuments,
    setActiveDialog,
    uploadDocument,
    startChat,
  } = useWorkspace();
  const [dragOver, setDragOver] = useState(false);
  const [selectedFolderId, setSelectedFolderId] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const headerActions = useMemo(
    () => (
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setActiveDialog({ type: "new-folder", parentId: null })}
        >
          <FolderPlus className="size-3.5" />
          New folder
        </Button>
        <Button size="sm" onClick={() => void startChat({})}>
          <MessageSquarePlus className="size-3.5" />
          New chat
        </Button>
      </div>
    ),
    [setActiveDialog, startChat],
  );

  usePageHeader([{ label: "Home" }], headerActions);

  const suggestedPrompts = useMemo(() => {
    const items: Array<{ docId: string; docTitle: string; question: string }> = [];
    for (const doc of allDocuments) {
      for (const question of doc.suggestedQuestions) {
        if (items.length < 3) {
          items.push({ docId: doc.id, docTitle: doc.title, question });
        }
      }
      if (items.length >= 3) break;
    }
    return items;
  }, [allDocuments]);

  const recentDocs = tree?.recentDocuments.slice(0, 6) ?? [];
  const recentChats = tree?.conversations.slice(0, 4) ?? [];
  const folders = tree?.folders ?? [];

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const folderId = selectedFolderId || null;
    for (const file of Array.from(files)) {
      await uploadDocument(file, folderId);
    }
  }

  async function askSuggested(docId: string, question: string) {
    try {
      const conv = await apiPost<ConversationDto>("/conversations", {
        scopeDocumentIds: [docId],
      });
      router.push(`/chat/${conv.id}?q=${encodeURIComponent(question)}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to start chat.");
    }
  }

  const namePrefix = user?.email.split("@")[0] ?? "there";

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          {getGreeting()}, {namePrefix}
        </h1>
        <p className="text-sm text-muted-foreground">
          Drop documents below, organize into folders, and ask cited questions across your workspace.
        </p>
      </div>

      <section
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void handleFiles(e.dataTransfer.files);
        }}
        className={cn(
          "rounded-xl border-2 border-dashed p-6 transition-colors duration-150",
          dragOver
            ? "border-primary bg-primary/5"
            : "border-border bg-card hover:border-muted-foreground/40",
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
          className="sr-only"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3.5">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Upload className="size-5" />
            </div>
            <div>
              <p className="text-sm font-medium">Upload PDF, DOCX, TXT, or Markdown</p>
              <p className="text-xs text-muted-foreground">
                Drag files anywhere here or choose from your computer.
              </p>
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            {folders.length > 0 ? (
              <select
                aria-label="Target folder"
                value={selectedFolderId}
                onChange={(e) => setSelectedFolderId(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="">Unfiled</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            ) : null}
            <Button type="button" onClick={() => fileInputRef.current?.click()}>
              Choose files
            </Button>
          </div>
        </div>
      </section>

      {suggestedPrompts.length > 0 ? (
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            <Sparkles className="size-3.5 text-primary" />
            <span>Suggested questions</span>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            {suggestedPrompts.map((item) => (
              <button
                key={`${item.docId}-${item.question}`}
                type="button"
                onClick={() => void askSuggested(item.docId, item.question)}
                className="group flex flex-col justify-between rounded-xl border bg-card p-4 text-left transition-all duration-150 hover:border-primary/40 hover:shadow-sm"
              >
                <p className="line-clamp-3 text-sm font-medium leading-snug">{item.question}</p>
                <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate">{item.docTitle}</span>
                  <ArrowRight className="size-3.5 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Recent documents</h2>
          <Link
            href="/documents"
            className="text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            View all
          </Link>
        </div>

        {recentDocs.length === 0 ? (
          <EmptyState
            title="No documents yet"
            description="Upload your first PDF, DOCX, Markdown, or text file to start asking cited questions."
            actionLabel="Upload document"
            onAction={() => fileInputRef.current?.click()}
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {recentDocs.map((doc) => {
              const version = doc.currentVersion ?? doc.latestVersion;
              return (
                <Card
                  key={doc.id}
                  className="group rounded-xl transition-all duration-150 hover:border-muted-foreground/30 hover:shadow-sm"
                >
                  <CardContent className="flex items-start justify-between gap-2 p-4">
                    <Link href={`/documents/${doc.id}`} className="flex min-w-0 flex-1 gap-3">
                      <FileIcon type={mimeToFileType(version?.mimeType)} />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <p className="truncate text-sm font-medium">{doc.title}</p>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <StatusBadge
                            status={version?.status ?? "QUEUED"}
                            stage={version?.stage ?? null}
                          />
                          <span>{formatRelativeDate(doc.updatedAt)}</span>
                        </div>
                      </div>
                    </Link>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`Actions for ${doc.title}`}
                          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100 data-[state=open]:opacity-100"
                        >
                          <MoreHorizontal className="size-4" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          disabled={!doc.currentVersion}
                          onClick={() => void startChat({ scopeDocumentIds: [doc.id] })}
                        >
                          Chat with document
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            setActiveDialog({
                              type: "rename-document",
                              id: doc.id,
                              currentTitle: doc.title,
                            })
                          }
                        >
                          Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            setActiveDialog({
                              type: "move-document",
                              id: doc.id,
                              currentTitle: doc.title,
                              currentFolderId: doc.folderId,
                            })
                          }
                        >
                          Move to folder
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() =>
                            setActiveDialog({
                              type: "delete-document",
                              id: doc.id,
                              title: doc.title,
                              citedMessageCount: doc.citedMessageCount,
                            })
                          }
                        >
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {recentChats.length > 0 ? (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Recent chats</h2>
            <Link
              href="/chat"
              className="text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              All chats
            </Link>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {recentChats.map((chat) => (
              <Link
                key={chat.id}
                href={`/chat/${chat.id}`}
                className="flex items-center gap-3 rounded-xl border bg-card p-3.5 transition-all duration-150 hover:border-muted-foreground/30 hover:shadow-sm"
              >
                <FileIcon type="chat" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{chat.title ?? "New chat"}</p>
                  <p className="text-xs text-muted-foreground">
                    {chat.folderName
                      ? `Folder: ${chat.folderName}`
                      : chat.scopeDocumentIds.length > 0
                        ? `${chat.scopeDocumentIds.length} scoped ${chat.scopeDocumentIds.length === 1 ? "document" : "documents"}`
                        : "All documents"}{" "}
                    · {formatRelativeDate(chat.updatedAt)}
                  </p>
                </div>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
