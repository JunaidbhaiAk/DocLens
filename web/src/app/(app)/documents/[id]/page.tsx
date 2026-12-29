"use client";

import { Download, MessageSquarePlus, MoreHorizontal, Sparkles, Upload, X } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { DocumentOverview } from "@/components/documents/DocumentOverview";
import { StatusBadge } from "@/components/documents/StatusBadge";
import { TextPreview } from "@/components/documents/TextPreview";
import { VersionList } from "@/components/documents/VersionList";
import {
  formatWatchOutCountLabel,
  WatchOutsSection,
} from "@/components/documents/WatchOutsSection";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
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
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  type BreadcrumbItem,
  usePageHeader,
  useWorkspace,
} from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiGet, apiPost, apiUpload } from "@/lib/api";
import {
  formatDisplayName,
  formatFileExtension,
  formatRelativeDate,
  pageReadNotices,
} from "@/lib/format";
import { fileBlockedReason } from "@/lib/fileScan";
import type {
  CitationDto,
  ConversationDto,
  DocumentDetailDto,
  DocumentListDto,
  JobDto,
  VersionChangeMetaDto,
} from "@/lib/types";
import { validateClientUploadFile } from "@/lib/uploadLimits";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

function isJobActive(job?: JobDto | null): boolean {
  return Boolean(job && (job.status === "QUEUED" || job.status === "RUNNING"));
}

function versionBannerMessage(versionNumber: number, changeMeta: VersionChangeMetaDto): string {
  if (changeMeta.status === "PENDING") {
    return `Version ${versionNumber} is live. Comparing it with the previous version…`;
  }
  if (changeMeta.status === "READY") {
    if (changeMeta.totalChanges === 0) {
      return `Version ${versionNumber} is live. No wording changes.`;
    }
    const noun = changeMeta.totalChanges === 1 ? "change" : "changes";
    return `Version ${versionNumber} is live. ${changeMeta.totalChanges} ${noun} found.`;
  }
  return `Version ${versionNumber} is live. Change summary unavailable.`;
}

export default function DocumentDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { allDocuments, refreshTree, setActiveDialog } = useWorkspace();
  const [doc, setDoc] = useState<DocumentDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [generatingOverview, setGeneratingOverview] = useState(false);
  const [generatingWatchOuts, setGeneratingWatchOuts] = useState(false);
  const [dismissedBannerId, setDismissedBannerId] = useState<string | null>(null);
  const [pdfModal, setPdfModal] = useState<{
    documentId: string;
    versionId: string;
    page: number;
    highlightText: string | null;
    title: string;
  } | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(`doclens-dismiss-changes-${params.id}`);
      if (saved) setDismissedBannerId(saved);
    } catch {
      // Ignore storage error
    }
  }, [params.id]);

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

  const docEntrySignature = useMemo(() => {
    const match = allDocuments.find((d) => d.id === params.id);
    if (!match) return "";
    return [
      match.updatedAt,
      match.currentVersion?.id ?? "",
      match.pendingVersion?.id ?? "",
      match.pendingVersion?.status ?? "",
      match.pendingVersion?.stage ?? "",
      match.preparing ? "1" : "0",
    ].join("|");
  }, [allDocuments, params.id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, docEntrySignature]);

  const overviewJobActive = isJobActive(doc?.overviewJob);
  const watchOutsJobActive = isJobActive(doc?.watchOutsJob);
  const changeSummaryJobActive = isJobActive(doc?.changeSummaryJob);
  const anyJobActive = overviewJobActive || watchOutsJobActive || changeSummaryJobActive;

  useEffect(() => {
    if (!anyJobActive) return;
    const timer = window.setInterval(() => {
      void loadDetail();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [anyJobActive, loadDetail]);

  const hasPending = Boolean(
    doc?.versions.some((v) => v.status === "QUEUED" || v.status === "PROCESSING"),
  );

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
      items.push({ label: formatDisplayName(doc.title) });
    }
    return items;
  }, [doc]);

  const headerActions = useMemo(() => {
    if (!doc) return null;
    return (
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={hasPending || uploading}
          onClick={() => fileInputRef.current?.click()}
          aria-label="Upload new version"
        >
          <Upload className="size-3.5" />
          <span className="hidden sm:inline">{uploading ? "Uploading…" : "New version"}</span>
        </Button>
        <Button
          variant="brand"
          size="sm"
          disabled={asking}
          onClick={() => void handleAskQuestion()}
        >
          <MessageSquarePlus className="size-3.5" />
          <span>Ask<span className="hidden sm:inline"> about this document</span></span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="size-8" aria-label="Document actions">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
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
      </div>
    );
  }, [asking, doc, handleAskQuestion, hasPending, setActiveDialog, uploading]);

  usePageHeader(breadcrumbs, headerActions);

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40 rounded-lg" />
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
  const hasLiveVersion = Boolean(
    currentVersion &&
      currentVersion.id === doc.currentVersionId &&
      currentVersion.status === "READY",
  );
  const latestVersion = doc.versions[0] ?? null;
  const failedWhileLive =
    latestVersion?.status === "FAILED" &&
    doc.currentVersionId !== null &&
    latestVersion.id !== doc.currentVersionId;
  const blockedReason = currentVersion ? fileBlockedReason(currentVersion) : null;
  const overview = currentVersion?.overview ?? null;
  const mimeType = currentVersion?.mimeType ?? "";
  const isPdf = mimeType === "application/pdf";
  const isTextPreviewable =
    mimeType.includes("markdown") || mimeType.startsWith("text/");
  const displayTitle = formatDisplayName(doc.title);

  const changeMeta = currentVersion?.changeSummary ?? null;
  const isWithin7Days = Boolean(
    currentVersion?.readyAt &&
      Date.now() - new Date(currentVersion.readyAt).getTime() <= 7 * 24 * 60 * 60 * 1000,
  );
  const showNewVersionBanner = Boolean(
    currentVersion &&
      currentVersion.versionNumber >= 2 &&
      changeMeta &&
      isWithin7Days &&
      dismissedBannerId !== currentVersion.id,
  );

  function dismissBanner(versionId: string) {
    setDismissedBannerId(versionId);
    try {
      window.localStorage.setItem(`doclens-dismiss-changes-${doc?.id}`, versionId);
    } catch {
      // Ignore
    }
  }

  const watchOutsData = currentVersion?.watchOuts ?? null;
  const watchOutCount = watchOutsData?.status === "READY" ? watchOutsData.items.length : 0;

  async function handleGenerateOverview() {
    if (!doc || generatingOverview || overviewJobActive) return;
    setGeneratingOverview(true);
    try {
      const job = await apiPost<JobDto>(`/documents/${doc.id}/overview`);
      setDoc((prev) => (prev ? { ...prev, overviewJob: job } : prev));
      await Promise.all([loadDetail(), refreshTree()]);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not retry the summary.");
    } finally {
      setGeneratingOverview(false);
    }
  }

  async function handleGenerateWatchOuts() {
    if (!doc || generatingWatchOuts || watchOutsJobActive) return;
    setGeneratingWatchOuts(true);
    try {
      const job = await apiPost<JobDto>(`/documents/${doc.id}/watch-outs`);
      setDoc((prev) => (prev ? { ...prev, watchOutsJob: job } : prev));
      await Promise.all([loadDetail(), refreshTree()]);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Watch-outs unavailable.");
    } finally {
      setGeneratingWatchOuts(false);
    }
  }

  // A watch-out clause shown like a citation, so the side panel can render its page with the
  // clause highlighted.
  function watchOutCitation(
    quote: string,
    page: number | null,
    sectionPath: string | null,
  ): CitationDto {
    return {
      id: `watch-out-${currentVersion?.id ?? ""}-${page ?? 0}`,
      marker: 1,
      documentId: doc?.id ?? null,
      versionId: currentVersion?.id ?? null,
      chunkId: null,
      documentTitle: doc?.title ?? null,
      mimeType: currentVersion?.mimeType ?? null,
      versionNumber: currentVersion?.versionNumber ?? null,
      pageStart: page,
      pageEnd: page,
      sectionPath,
      quote,
      supportingText: quote,
      sourceDeleted: false,
      sourceSuperseded: false,
    };
  }

  function openFullPdf(cit: CitationDto) {
    if (cit.documentId && cit.versionId) {
      setPdfModal({
        documentId: cit.documentId,
        versionId: cit.versionId,
        page: cit.pageStart ?? 1,
        highlightText: cit.supportingText,
        title: formatDisplayName(cit.documentTitle ?? "Document"),
      });
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
        className="sr-only"
        aria-label="Upload new document version"
        onChange={handleNewVersionFile}
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <FileIcon
            type={mimeToFileType(currentVersion?.mimeType)}
            tile
            className="size-10 [&_svg]:size-5"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <h1 className="truncate font-serif text-[26px] font-medium tracking-[-0.02em]">
                    {displayTitle}
                  </h1>
                </TooltipTrigger>
                <TooltipContent>{doc.title}</TooltipContent>
              </Tooltip>
              <StatusBadge
                status={latestVersion?.status ?? "QUEUED"}
                stage={latestVersion?.stage ?? null}
                errorMessage={latestVersion?.errorMessage ?? null}
              />
            </div>
            <p className="text-xs tabular-nums text-muted-foreground">
              {formatFileExtension(currentVersion?.mimeType)}
              {currentVersion ? ` · v${currentVersion.versionNumber}` : ""}
              {currentVersion?.pageCount ? ` · ${currentVersion.pageCount} pages` : ""}
              {watchOutCount > 0 ? (
                <>
                  {" · "}
                  <a href="#watch-outs" className="hover:text-foreground hover:underline">
                    {formatWatchOutCountLabel(watchOutCount)}
                  </a>
                </>
              ) : null}
            </p>
          </div>
        </div>
      </div>

      {showNewVersionBanner && currentVersion && changeMeta ? (
        <div className="studio-view flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-brand/35 bg-highlight/45 px-4 py-2.5 text-[13px] shadow-sheet">
          <div className="flex items-center gap-2 text-foreground">
            <Sparkles className="size-4 shrink-0 text-brand-strong" aria-hidden="true" />
            <span role={changeMeta.status === "PENDING" ? "status" : undefined}>
              {versionBannerMessage(currentVersion.versionNumber, changeMeta)}
            </span>
            <Link
              href={`/documents/${doc.id}/versions/${currentVersion.id}/changes`}
              className="font-semibold text-brand-strong hover:underline"
            >
              See changes
            </Link>
          </div>
          <button
            type="button"
            aria-label="Dismiss version banner"
            onClick={() => dismissBanner(currentVersion.id)}
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}

      {pageReadNotices(currentVersion ?? {}).map((notice) => (
        <ErrorBanner key={notice} variant="warning" message={notice} />
      ))}

      {failedWhileLive && currentVersion && latestVersion ? (
        <ErrorBanner
          variant="warning"
          message={`v${latestVersion.versionNumber} failed: ${latestVersion.errorMessage ?? "Processing failed."} v${currentVersion.versionNumber} stays live.`}
        />
      ) : null}

      <Tabs defaultValue="overview" className="space-y-5">
        <TabsList variant="line" className="h-auto w-full justify-start gap-5 border-b border-border p-0">
          {[
            { value: "overview", label: "Overview" },
            { value: "chats", label: "Chats", count: doc.conversations.length },
            { value: "versions", label: "Versions", count: doc.versions.length },
            { value: "preview", label: "Preview" },
          ].map((tab) => (
            <TabsTrigger
              key={tab.value}
              value={tab.value}
              className="flex-none rounded-none px-0.5 pb-2.5 pt-1 text-[13.5px] after:inset-x-0!"
            >
              {tab.label}
              {tab.count !== undefined ? (
                <span className="tabular-nums text-muted-foreground">{tab.count}</span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="overview">
          <DocumentOverview
            overview={overview}
            writing={overviewJobActive || (hasPending && !hasLiveVersion)}
            retrying={generatingOverview || overviewJobActive}
            hasLiveVersion={hasLiveVersion}
            onRetry={() => void handleGenerateOverview()}
            asking={asking}
            onAskQuestion={(q) => void handleAskQuestion(q)}
            onAskOwn={() => void handleAskQuestion()}
            details={[
              { label: "Type", value: formatFileExtension(currentVersion?.mimeType) },
              ...(currentVersion?.pageCount
                ? [{ label: "Pages", value: String(currentVersion.pageCount) }]
                : []),
              ...(currentVersion
                ? [{ label: "Version", value: `${currentVersion.versionNumber} (live)` }]
                : []),
              ...(currentVersion?.readyAt
                ? [{ label: "Updated", value: formatRelativeDate(currentVersion.readyAt) }]
                : []),
              { label: "Cited in", value: `${doc.citedMessageCount} ${doc.citedMessageCount === 1 ? "answer" : "answers"}` },
            ]}
            watchOutsSlot={
              <WatchOutsSection
                watchOuts={watchOutsData}
                processing={hasPending}
                generating={generatingWatchOuts || watchOutsJobActive}
                asking={asking}
                onGenerate={() => void handleGenerateWatchOuts()}
                onAskQuestion={(q) => void handleAskQuestion(q)}
                toCitation={watchOutCitation}
                onOpenPdf={openFullPdf}
              />
            }
          />
        </TabsContent>

        <TabsContent value="chats" className="max-w-3xl space-y-3">
          {doc.conversations.length === 0 ? (
            <EmptyState
              title="No chats yet"
              actionLabel="Ask about this document"
              actionVariant="outline"
              onAction={() => void handleAskQuestion()}
            />
          ) : (
            <div className="overflow-hidden rounded-[14px] border border-border bg-card">
              <div className="divide-y divide-border">
                {doc.conversations.map((conv) => (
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
          )}
        </TabsContent>

        <TabsContent value="versions" className="max-w-3xl">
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
          {currentVersion && blockedReason ? (
            <div className="rounded-[14px] border border-border bg-card p-6">
              <p role="status" className="text-center text-[13px] text-muted-foreground">
                {blockedReason}
              </p>
            </div>
          ) : currentVersion && isPdf ? (
            <div className="rounded-[14px] border border-border bg-card p-4">
              <PdfViewer documentId={doc.id} versionId={currentVersion.id} initialPage={1} />
            </div>
          ) : currentVersion && isTextPreviewable ? (
            <div className="space-y-4 rounded-[6px] border border-border bg-sheet p-6 shadow-sheet">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <span className="text-xs font-medium text-muted-foreground">
                  v{currentVersion.versionNumber} · {formatFileExtension(currentVersion.mimeType)}
                </span>
                <Button asChild variant="outline" size="sm">
                  <a
                    href={`/api/documents/${doc.id}/versions/${currentVersion.id}/file`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Download className="size-3.5" />
                    Download
                  </a>
                </Button>
              </div>
              <TextPreview
                documentId={doc.id}
                versionId={currentVersion.id}
                mimeType={currentVersion.mimeType}
              />
            </div>
          ) : currentVersion ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-5">
              <div>
                <p className="text-[13px] font-medium">Preview unavailable for DOCX</p>
                <p className="text-xs text-muted-foreground">{currentVersion.mimeType}</p>
              </div>
              <Button asChild variant="outline" size="sm">
                <a
                  href={`/api/documents/${doc.id}/versions/${currentVersion.id}/file`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Download className="size-3.5" />
                  Download
                </a>
              </Button>
            </div>
          ) : null}
        </TabsContent>
      </Tabs>

      <Dialog open={pdfModal !== null} onOpenChange={(open) => !open && setPdfModal(null)}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>{pdfModal?.title ?? "Document"}</DialogTitle>
          </DialogHeader>
          {pdfModal ? (
            <PdfViewer
              documentId={pdfModal.documentId}
              versionId={pdfModal.versionId}
              initialPage={pdfModal.page}
              highlightText={pdfModal.highlightText}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
