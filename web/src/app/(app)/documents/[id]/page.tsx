"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { DocumentOverview } from "@/components/documents/DocumentOverview";
import { VersionList } from "@/components/documents/VersionList";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Spinner } from "@/components/ui/Spinner";
import { ApiError, apiDelete, apiGet, apiPost, apiUpload } from "@/lib/api";
import type { ConversationDto, DocumentDetailDto, DocumentListDto } from "@/lib/types";
import { validateClientUploadFile } from "@/lib/uploadLimits";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

export default function DocumentDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [doc, setDoc] = useState<DocumentDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadDetail = useCallback(async () => {
    try {
      const data = await apiGet<DocumentDetailDto>(`/documents/${params.id}`);
      setDoc(data);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        return;
      }
      setError(err instanceof ApiError ? err.message : "Failed to load document.");
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const hasPending = Boolean(
    doc?.versions.some((v) => v.status === "QUEUED" || v.status === "PROCESSING"),
  );

  useEffect(() => {
    if (!hasPending) {
      return;
    }
    const timer = setInterval(() => {
      void loadDetail();
    }, 3000);
    return () => clearInterval(timer);
  }, [hasPending, loadDetail]);

  async function handleAskQuestion(question: string) {
    if (!doc || asking) {
      return;
    }
    setAsking(true);
    try {
      const conv = await apiPost<ConversationDto>("/conversations", {
        scopeDocumentIds: [doc.id],
      });
      router.push(`/chat/${conv.id}?q=${encodeURIComponent(question)}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to start chat.");
      setAsking(false);
    }
  }

  async function handleNewVersionFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !doc) {
      return;
    }

    const validationError = validateClientUploadFile(file);
    if (validationError) {
      toast.error(validationError);
      return;
    }

    setUploading(true);
    try {
      await apiUpload<DocumentListDto>(`/documents/${doc.id}/versions`, file);
      toast.success(`Uploaded new version from "${file.name}"`);
      await loadDetail();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to upload new version.");
    } finally {
      setUploading(false);
    }
  }

  async function handleDeleteDocument() {
    if (!doc) {
      return;
    }
    setDeleting(true);
    try {
      await apiDelete<void>(`/documents/${doc.id}`);
      toast.success(`Deleted "${doc.title}"`);
      router.push("/documents");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to delete document.");
      setDeleting(false);
    }
  }

  if (loading) {
    return <Spinner label="Loading document..." />;
  }

  if (error || !doc) {
    return (
      <div className="space-y-4">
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
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
        className="sr-only"
        aria-label="Upload new document version"
        onChange={handleNewVersionFile}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/documents" className="text-xs text-muted-foreground hover:underline">
            ← Back to documents
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{doc.title}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={hasPending || uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? "Uploading..." : "Upload new version"}
          </Button>
          <Button
            type="button"
            disabled={asking}
            onClick={() => void handleAskQuestion("Summarize the key points in this document.")}
          >
            Chat with this document
          </Button>
          <Button type="button" variant="destructive" onClick={() => setDeleteOpen(true)}>
            Delete
          </Button>
        </div>
      </div>

      {failedWhileLive && currentVersion && latestVersion ? (
        <ErrorBanner
          variant="warning"
          message={`Latest upload (v${latestVersion.versionNumber}) failed: ${latestVersion.errorMessage ?? "Processing failed."} Version v${currentVersion.versionNumber} stays live.`}
        />
      ) : null}

      <DocumentOverview overview={overview} asking={asking} onAskQuestion={handleAskQuestion} />

      <VersionList
        documentId={doc.id}
        currentVersionId={doc.currentVersionId}
        versions={doc.versions}
        onChanged={loadDetail}
      />

      {currentVersion && isPdf ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Document Preview (v{currentVersion.versionNumber})</CardTitle>
          </CardHeader>
          <CardContent>
            <PdfViewer documentId={doc.id} versionId={currentVersion.id} initialPage={1} />
          </CardContent>
        </Card>
      ) : null}

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete "${doc.title}"?`}
        description={`Deletes ${doc.versions.length} ${doc.versions.length === 1 ? "version" : "versions"}. ${doc.citedMessageCount} chat ${doc.citedMessageCount === 1 ? "answer" : "answers"} that used this document will be removed.`}
        busy={deleting}
        onConfirm={handleDeleteDocument}
      />
    </div>
  );
}
