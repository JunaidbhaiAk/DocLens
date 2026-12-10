"use client";

import { ArrowRight, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { FileIcon } from "@/components/ui/FileIcon";
import { usePageHeader, useWorkspace } from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiPost } from "@/lib/api";
import { formatDisplayName, formatRelativeDate } from "@/lib/format";
import type { ConversationDto } from "@/lib/types";

export default function HomePage() {
  const router = useRouter();
  const { tree, allDocuments, setActiveDialog, uploadDocument } = useWorkspace();
  const [dragging, setDragging] = useState(false);
  const dragDepthRef = useRef(0);

  usePageHeader([{ label: "Home" }]);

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
  const recentChats = tree?.conversations.slice(0, 5) ?? [];
  const folders = tree?.folders ?? [];
  const isEmpty = allDocuments.length === 0 && folders.length === 0 && recentChats.length === 0;

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      await uploadDocument(file, null);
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

  return (
    <div
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          dragDepthRef.current += 1;
          setDragging(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
        }
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragging(false);
        void handleFiles(e.dataTransfer.files);
      }}
      className="relative mx-auto max-w-4xl space-y-8"
    >
      {dragging ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-indigo-600 bg-card px-10 py-8 shadow-sm">
            <Upload className="size-5 text-indigo-600 dark:text-indigo-400" />
            <p className="text-[13px] font-medium">Drop files to upload</p>
          </div>
        </div>
      ) : null}

      {isEmpty ? (
        <div className="pt-12">
          <EmptyState
            title="No documents yet"
            actionLabel="Upload"
            onAction={() => setActiveDialog({ type: "upload", folderId: null })}
          />
        </div>
      ) : (
        <>
          {recentDocs.length > 0 ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-[13px] font-medium text-foreground">Recent</h2>
                <Link
                  href="/documents"
                  className="text-xs text-indigo-600 transition-colors duration-[120ms] hover:underline dark:text-indigo-400"
                >
                  All documents
                </Link>
              </div>
              <DocumentTable documents={recentDocs} showFolder />
            </section>
          ) : null}

          {recentChats.length > 0 ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-[13px] font-medium text-foreground">Continue chatting</h2>
                <Link
                  href="/chat"
                  className="text-xs text-indigo-600 transition-colors duration-[120ms] hover:underline dark:text-indigo-400"
                >
                  All chats
                </Link>
              </div>
              <div className="overflow-hidden rounded-lg border border-border bg-card">
                <div className="divide-y divide-border">
                  {recentChats.map((chat) => (
                    <Link
                      key={chat.id}
                      href={`/chat/${chat.id}`}
                      className="flex h-10 items-center justify-between gap-3 px-3 text-[13px] transition-colors duration-[120ms] hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2.5">
                        <FileIcon type="chat" />
                        <span className="truncate font-medium text-foreground">
                          {chat.title ?? "Untitled chat"}
                        </span>
                      </span>
                      <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                        {chat.folderName ??
                          (chat.scopeDocumentIds.length > 0
                            ? `${chat.scopeDocumentIds.length} docs`
                            : "All")}
                      </span>
                      <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                        {formatRelativeDate(chat.updatedAt)}
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            </section>
          ) : null}

          {suggestedPrompts.length > 0 ? (
            <section className="space-y-2">
              <h2 className="text-[13px] font-medium text-foreground">Suggested</h2>
              <div className="overflow-hidden rounded-lg border border-border bg-card">
                <div className="divide-y divide-border">
                  {suggestedPrompts.map((item) => (
                    <button
                      key={`${item.docId}-${item.question}`}
                      type="button"
                      onClick={() => void askSuggested(item.docId, item.question)}
                      className="group flex w-full items-center justify-between gap-4 px-3 py-2.5 text-left text-[13px] transition-colors duration-[120ms] hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                    >
                      <span className="min-w-0 flex-1 truncate text-foreground">
                        {item.question}
                      </span>
                      <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                        {formatDisplayName(item.docTitle)}
                      </span>
                      <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-[120ms] group-hover:translate-x-0.5 group-hover:text-foreground" />
                    </button>
                  ))}
                </div>
              </div>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
