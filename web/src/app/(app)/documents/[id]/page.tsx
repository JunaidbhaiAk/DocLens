"use client";

import { MessageSquarePlus, MoreHorizontal, Upload } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { DocumentOverview } from "@/components/documents/DocumentOverview";
import { StatusBadge } from "@/components/documents/StatusBadge";
import { VersionList } from "@/components/documents/VersionList";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type BreadcrumbItem,
  usePageHeader,
  useWorkspace,
} from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiGet, apiPost, apiUpload } from "@/lib/api";
import type { ConversationDto, DocumentDetailDto, DocumentListDto } from "@/lib/types";
import { validateClientUploadFile } from "@/lib/uploadLimits";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

export default function DocumentDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { tree, refreshTree, setActiveDialog } = useWorkspace();
  const [doc, setDoc] = useState<DocumentDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [uploading, setUploading] = useState(false);

  const loadDetail = useCallback(async () => {
    try {
      const data = await apiGet<DocumentDetailDto>(`/documents/${params.id}`);
      setDoc(data);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setError(err instanceof ApiError ? err.message : "Failed to load document.");
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, tree]);

  const hasPending = Boolean(
    doc?.versions.some((v) => v.status === "QUEUED" || v.status === "PROCESSING"),
  );

  useEffect(() => {
    if (!hasPending) return;
    const timer = window.setInterval(() => void loadDetail(), 3000);
    return () => window.clearInterval(timer);
  }, [hasPending, loadDetail]);

  const handleAskQuestion = useCallback(
    async (question?: string) => {
      if (!doc || asking) return;
      setAsking(true);
      try {
        const conv = await apiPost<ConversationDto>("/conversations", {
          scopeDocumentIds: [doc.id],
        });
        await refreshTree();
        router.push(
          question ? `/chat/${conv.id}?q=${encodeURIComponent(question)}` : `/chat/${conv.id}`,
        );
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Failed to start chat.");
        setAsking(false);
      }
    },
    [asking, doc, refreshTree, router],
  );

  async function handleNewVersionFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !doc) return;

    const validationError = validateClientUploadFile(file);
    if (validationError) {
      toast.error(validationError);
      return;
    }

    setUploading(true);
    try {
      await apiUpload<DocumentListDto>(`/documents/${doc.id}/versions`, file);
      toast.success(`Uploaded new version from "${file.name}"`);
      await Promise.all([loadDetail(), refreshTree()]);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to upload new version.");
    } finally {
      setUploading(false);
    }
  }

  const breadcrumbs = useMemo<BreadcrumbItem[]>(() => {
    const items: BreadcrumbItem[] = [{ label: "Home", href: "/home" }];
    if (doc) {
      for (const crumb of doc.breadcrumbs) {
        items.push({ label: crumb.name, href: `/folders/${crumb.id}` });
      }
      items.push({ label: doc.title });
    }
    return items;
  }, [doc]);

  const headerActions = useMemo(() => {
    if (!doc) return null;
    return (
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={asking} onClick={() => void handleAskQuestion()}>
          <MessageSquarePlus className="size-3.5" />
          Chat with document
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="outline" className="size-8" aria-label="Document actions">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={hasPending || uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              Upload new version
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
              Delete document
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }, [asking, doc, handleAskQuestion, hasPending, setActiveDialog, uploading]);

  usePageHeader(breadcrumbs, headerActions);

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-44 rounded-xl" />
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <ErrorBanner message={error ?? "Document not found."} onRetry={() => void loadDetail()} />
        <Button asChild variant="outline" size="sm">
          <Link href="/documents">Back to documents</Link>
        </Button>
      </div>
    );
  }

  const currentVersion =
    doc.versions.find((v) => v.id === doc.currentVersionId) ?? doc.versions[0] ?? null;
  const latestVersion = doc.versions[0] ?? null;
  const failedWhileLive =
    latestVersion?.status === "FAILED" &&
    doc.currentVersionId !== null &&
    latestVersion.id !== doc.currentVersionId;
  const overview = currentVersion?.overview ?? null;
  const isPdf = currentVersion?.mimeType === "application/pdf";

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
        className="sr-only"
        aria-label="Upload new document version"
        onChange={handleNewVersionFile}
      />

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <FileIcon type={mimeToFileType(currentVersion?.mimeType)} size="lg" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">{doc.title}</h1>
              {currentVersion ? (
                <Badge variant="outline">v{currentVersion.versionNumber}</Badge>
              ) : null}
              <StatusBadge
                status={latestVersion?.status ?? "QUEUED"}
                stage={latestVersion?.stage ?? null}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {doc.versions.length} {doc.versions.length === 1 ? "version" : "versions"} · Cited in{" "}
              {doc.citedMessageCount} {doc.citedMessageCount === 1 ? "answer" : "answers"}
            </p>
          </div>
        </div>

        <Button
          size="sm"
          variant="outline"
          disabled={hasPending || uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload className="size-3.5" />
          {uploading ? "Uploading…" : "New version"}
        </Button>
      </div>

      {failedWhileLive && currentVersion && latestVersion ? (
        <ErrorBanner
          variant="warning"
          message={`Latest upload (v${latestVersion.versionNumber}) failed: ${latestVersion.errorMessage ?? "Processing failed."} Version v${currentVersion.versionNumber} stays live.`}
        />
      ) : null}

      <Tabs defaultValue="overview" className="space-y-4">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="chats">Chats ({doc.conversations.length})</TabsTrigger>
          <TabsTrigger value="versions">Versions ({doc.versions.length})</TabsTrigger>
          <TabsTrigger value="preview">Preview</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <DocumentOverview
            overview={overview}
            asking={asking}
            onAskQuestion={(q) => void handleAskQuestion(q)}
          />
        </TabsContent>

        <TabsContent value="chats" className="space-y-3">
          {doc.conversations.length === 0 ? (
            <EmptyState
              title="No chats about this document yet"
              description="Start a dedicated conversation scoped specifically to this document."
              actionLabel="Chat with document"
              onAction={() => void handleAskQuestion()}
            />
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {doc.conversations.map((conv) => (
                <Link
                  key={conv.id}
                  href={`/chat/${conv.id}`}
                  className="flex items-center gap-3 rounded-xl border bg-card p-3.5 transition-all hover:border-muted-foreground/30 hover:shadow-sm"
                >
                  <FileIcon type="chat" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{conv.title ?? "Untitled chat"}</p>
                    <p className="text-xs text-muted-foreground">
                      Updated {new Date(conv.updatedAt).toLocaleDateString()}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="versions">
          <VersionList
            documentId={doc.id}
            currentVersionId={doc.currentVersionId}
            versions={doc.versions}
            onChanged={async () => {
              await Promise.all([loadDetail(), refreshTree()]);
            }}
          />
        </TabsContent>

        <TabsContent value="preview">
          {currentVersion && isPdf ? (
            <Card className="rounded-xl">
              <CardHeader>
                <CardTitle className="text-base">
                  Document Preview (v{currentVersion.versionNumber})
                </CardTitle>
              </CardHeader>
              <CardContent>
                <PdfViewer documentId={doc.id} versionId={currentVersion.id} initialPage={1} />
              </CardContent>
            </Card>
          ) : currentVersion ? (
            <Card className="rounded-xl">
              <CardContent className="flex flex-wrap items-center justify-between gap-3 p-6">
                <div>
                  <p className="text-sm font-medium">Inline PDF preview not available for this format</p>
                  <p className="text-xs text-muted-foreground">
                    Format: {currentVersion.mimeType}
                  </p>
                </div>
                <Button asChild variant="outline" size="sm">
                  <a
                    href={`/api/documents/${doc.id}/versions/${currentVersion.id}/file`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Download file
                  </a>
                </Button>
              </CardContent>
            </Card>
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
