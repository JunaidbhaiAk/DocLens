"use client";

import {
  FolderPlus,
  MessageSquarePlus,
  MoreHorizontal,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type BreadcrumbItem,
  usePageHeader,
  useWorkspace,
} from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiGet } from "@/lib/api";
import type { FolderDetailDto } from "@/lib/types";
import { cn } from "@/lib/utils";

export default function FolderDetailPage() {
  const params = useParams<{ id: string }>();
  const { tree, setActiveDialog, uploadDocument, startChat } = useWorkspace();
  const [folder, setFolder] = useState<FolderDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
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
        <Button size="sm" onClick={() => void startChat({ folderId: folder.id })}>
          <MessageSquarePlus className="size-3.5" />
          Ask folder
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="outline" className="size-8" aria-label="Folder options">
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
      <div className="mx-auto max-w-5xl space-y-6">
        <Skeleton className="h-8 w-56" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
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
        "mx-auto max-w-5xl space-y-6 rounded-xl transition-colors",
        dragOver && "ring-2 ring-primary ring-offset-4 ring-offset-background",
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <FileIcon type="folder" size="lg" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{folder.name}</h1>
            <p className="text-xs text-muted-foreground">
              {folder.counts.documents} {folder.counts.documents === 1 ? "document" : "documents"} ·{" "}
              {folder.counts.subfolders} {folder.counts.subfolders === 1 ? "subfolder" : "subfolders"}
            </p>
          </div>
        </div>
        {depth < 3 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setActiveDialog({
                type: "new-folder",
                parentId: folder.id,
                parentName: folder.name,
              })
            }
          >
            <FolderPlus className="size-3.5" />
            New subfolder
          </Button>
        ) : null}
      </div>

      {isEmpty ? (
        <EmptyState
          title="This folder is empty"
          description="Drag and drop documents here, or upload files directly into this folder."
          actionLabel="Upload to folder"
          onAction={() => fileInputRef.current?.click()}
        />
      ) : (
        <div className="space-y-6">
          {folder.subfolders.length > 0 ? (
            <section className="space-y-3">
              <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Subfolders
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {folder.subfolders.map((sub) => (
                  <Card
                    key={sub.id}
                    className="group rounded-xl transition-all duration-150 hover:border-muted-foreground/30 hover:shadow-sm"
                  >
                    <CardContent className="flex items-center justify-between gap-2 p-4">
                      <Link href={`/folders/${sub.id}`} className="flex min-w-0 flex-1 items-center gap-3">
                        <FileIcon type="folder" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{sub.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {sub.documentCount} {sub.documentCount === 1 ? "doc" : "docs"}
                          </p>
                        </div>
                      </Link>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            aria-label={`Actions for ${sub.name}`}
                            className="flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted group-hover:opacity-100 data-[state=open]:opacity-100"
                          >
                            <MoreHorizontal className="size-4" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onClick={() => void startChat({ folderId: sub.id })}
                          >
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
                    </CardContent>
                  </Card>
                ))}
              </div>
            </section>
          ) : null}

          {folder.documents.length > 0 ? (
            <section className="space-y-3">
              <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Documents
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {folder.documents.map((doc) => {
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
                            <StatusBadge
                              status={version?.status ?? "QUEUED"}
                              stage={version?.stage ?? null}
                            />
                          </div>
                        </Link>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={`Actions for ${doc.title}`}
                              className="flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted group-hover:opacity-100 data-[state=open]:opacity-100"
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
            </section>
          ) : null}
        </div>
      )}

      {folder.conversations.length > 0 ? (
        <section className="space-y-3 pt-2">
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Folder chats
          </h2>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {folder.conversations.map((conv) => (
              <Link
                key={conv.id}
                href={`/chat/${conv.id}`}
                className="flex items-center gap-3 rounded-xl border bg-card p-3.5 transition-all hover:border-muted-foreground/30 hover:shadow-sm"
              >
                <FileIcon type="chat" />
                <span className="truncate text-sm font-medium">
                  {conv.title ?? "Untitled folder chat"}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
