"use client";

import { MessageSquarePlus, MoreHorizontal, Upload } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { FileIcon } from "@/components/ui/FileIcon";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type BreadcrumbItem,
  usePageHeader,
  useWorkspace,
} from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiGet } from "@/lib/api";
import { formatRelativeDate } from "@/lib/format";
import type { FolderDetailDto } from "@/lib/types";

export default function FolderDetailPage() {
  const params = useParams<{ id: string }>();
  const { tree, setActiveDialog, uploadDocument, startChat } = useWorkspace();
  const [folder, setFolder] = useState<FolderDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadFolder = useCallback(async () => {
    try {
      const data = await apiGet<FolderDetailDto>(`/folders/${params.id}`);
      setFolder(data);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load folder.");
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    void loadFolder();
  }, [loadFolder, tree]);

  const breadcrumbs = useMemo<BreadcrumbItem[]>(() => {
    const items: BreadcrumbItem[] = [{ label: "Home", href: "/home" }];
    if (folder) {
      for (const crumb of folder.breadcrumbs) {
        items.push({ label: crumb.name, href: `/folders/${crumb.id}` });
      }
    }
    return items;
  }, [folder]);

  const depth = folder ? folder.breadcrumbs.length : 1;

  const headerActions = useMemo(() => {
    if (!folder) return null;
    return (
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
          <Upload className="size-3.5" />
          Upload
        </Button>
        <Button variant="brand" size="sm" onClick={() => void startChat({ folderId: folder.id })}>
          <MessageSquarePlus className="size-3.5" />
          Ask about this folder
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="size-8" aria-label="Folder actions">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {depth < 3 ? (
              <DropdownMenuItem
                onClick={() =>
                  setActiveDialog({
                    type: "new-folder",
                    parentId: folder.id,
                    parentName: folder.name,
                  })
                }
              >
                New subfolder
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onClick={() =>
                setActiveDialog({
                  type: "rename-folder",
                  id: folder.id,
                  currentName: folder.name,
                })
              }
            >
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                setActiveDialog({
                  type: "move-folder",
                  id: folder.id,
                  currentName: folder.name,
                  currentParentId: folder.parentId,
                })
              }
            >
              Move
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() =>
                setActiveDialog({
                  type: "delete-folder",
                  id: folder.id,
                  name: folder.name,
                  documentCount: folder.counts.documents,
                  subfolderCount: folder.counts.subfolders,
                })
              }
            >
              Delete folder
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }, [depth, folder, setActiveDialog, startChat]);

  usePageHeader(breadcrumbs, headerActions);

  async function handleFiles(files: FileList | null) {
    if (!files || !folder) return;
    for (const file of Array.from(files)) {
      await uploadDocument(file, folder.id);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-32 w-full rounded-lg" />
      </div>
    );
  }

  if (error || !folder) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <ErrorBanner message={error ?? "Folder not found."} onRetry={() => void loadFolder()} />
        <Button asChild variant="outline" size="sm">
          <Link href="/home">Back to Home</Link>
        </Button>
      </div>
    );
  }

  const isEmpty = folder.subfolders.length === 0 && folder.documents.length === 0;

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
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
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
      className="relative mx-auto max-w-4xl space-y-6"
    >
      {dragging ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2 rounded-[14px] border border-dashed border-brand bg-highlight/40 px-10 py-8 shadow-sheet">
            <Upload className="size-5 text-brand-strong" />
            <p className="text-[13px] font-semibold text-foreground">
              Drop files into {folder.name}
            </p>
          </div>
        </div>
      ) : null}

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

      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <FileIcon type="folder" />
          <h1 className="font-serif text-[26px] font-medium tracking-[-0.02em]">
            {folder.name}
          </h1>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {folder.counts.documents} {folder.counts.documents === 1 ? "doc" : "docs"} ·{" "}
          {folder.counts.subfolders} {folder.counts.subfolders === 1 ? "subfolder" : "subfolders"}
        </span>
      </div>

      {isEmpty ? (
        <EmptyState
          title="Empty folder"
          actionLabel="Upload"
          actionVariant="outline"
          onAction={() => fileInputRef.current?.click()}
        />
      ) : (
        <div className="space-y-6">
          {folder.subfolders.length > 0 ? (
            <section className="space-y-2">
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                Subfolders
              </h2>
              <div className="overflow-hidden rounded-[14px] border border-border bg-card">
                <div className="divide-y divide-border">
                  {folder.subfolders.map((sub) => (
                    <div
                      key={sub.id}
                      className="group flex h-11 items-center gap-3 px-3.5 text-[13px] transition-colors duration-[120ms] hover:bg-accent"
                    >
                      <Link
                        href={`/folders/${sub.id}`}
                        className="flex min-w-0 flex-1 items-center gap-2.5"
                      >
                        <FileIcon type="folder" />
                        <span className="truncate font-medium text-foreground">{sub.name}</span>
                      </Link>
                      <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                        {sub.documentCount} {sub.documentCount === 1 ? "doc" : "docs"}
                      </span>
                      <div className="flex w-7 shrink-0 items-center justify-end">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={`Actions for ${sub.name}`}
                              className="flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-[120ms] hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                            >
                              <MoreHorizontal className="size-4" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => void startChat({ folderId: sub.id })}>
                              Ask folder
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() =>
                                setActiveDialog({
                                  type: "rename-folder",
                                  id: sub.id,
                                  currentName: sub.name,
                                })
                              }
                            >
                              Rename
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() =>
                                setActiveDialog({
                                  type: "move-folder",
                                  id: sub.id,
                                  currentName: sub.name,
                                  currentParentId: sub.parentId,
                                })
                              }
                            >
                              Move
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() =>
                                setActiveDialog({
                                  type: "delete-folder",
                                  id: sub.id,
                                  name: sub.name,
                                  documentCount: sub.documentCount,
                                  subfolderCount: sub.subfolderCount,
                                })
                              }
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
            </section>
          ) : null}

          {folder.documents.length > 0 ? (
            <section className="space-y-2">
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                Documents
              </h2>
              <DocumentTable documents={folder.documents} />
            </section>
          ) : null}
        </div>
      )}

      {folder.conversations.length > 0 ? (
        <section className="space-y-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
            Chats
          </h2>
          <div className="overflow-hidden rounded-[14px] border border-border bg-card">
            <div className="divide-y divide-border">
              {folder.conversations.map((conv) => (
                <Link
                  key={conv.id}
                  href={`/chat/${conv.id}`}
                  className="flex h-11 items-center justify-between gap-3 px-3.5 text-[13px] transition-colors duration-[120ms] hover:bg-accent"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2.5">
                    <FileIcon type="chat" />
                    <span className="truncate font-medium text-foreground">
                      {conv.title ?? "Untitled chat"}
                    </span>
                  </span>
                  <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {formatRelativeDate(conv.updatedAt)}
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
