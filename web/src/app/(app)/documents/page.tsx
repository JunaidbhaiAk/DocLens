"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { UploadDropzone } from "@/components/documents/UploadDropzone";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Spinner } from "@/components/ui/Spinner";
import { ApiError, apiGet } from "@/lib/api";
import type { DocumentListDto } from "@/lib/types";

interface ListDocumentsResponse {
  documents: DocumentListDto[];
}

export default function DocumentsPage() {
  const [documents, setDocuments] = useState<DocumentListDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const previousStatusRef = useRef<Map<string, string>>(new Map());

  const loadDocuments = useCallback(async () => {
    try {
      const data = await apiGet<ListDocumentsResponse>("/documents");
      const prevMap = previousStatusRef.current;
      const nextMap = new Map<string, string>();

      for (const doc of data.documents) {
        const status = doc.latestVersion?.status;
        if (status) {
          nextMap.set(doc.id, status);
          const prevStatus = prevMap.get(doc.id);
          if (prevStatus && prevStatus !== status) {
            if (status === "READY") {
              toast.success(`"${doc.title}" is ready`);
            } else if (status === "FAILED") {
              const reason = doc.latestVersion?.errorMessage ?? "Processing failed";
              toast.error(`"${doc.title}" failed: ${reason}`);
            }
          }
        }
      }

      previousStatusRef.current = nextMap;
      setDocuments(data.documents);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        return;
      }
      setError(err instanceof ApiError ? err.message : "Failed to load documents.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  const hasPending = documents.some((doc) => doc.pendingVersion !== null);

  useEffect(() => {
    if (!hasPending) {
      return;
    }

    const timer = setInterval(() => {
      void loadDocuments();
    }, 3000);

    return () => {
      clearInterval(timer);
    };
  }, [hasPending, loadDocuments]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Upload PDF, DOCX, TXT, or Markdown files to index and ask cited questions.
        </p>
      </div>

      <UploadDropzone existingDocuments={documents} onUploaded={loadDocuments} />

      {loading ? <Spinner label="Loading documents..." /> : null}

      {!loading && error ? (
        <ErrorBanner message={error} onRetry={() => void loadDocuments()} />
      ) : null}

      {!loading && !error && documents.length === 0 ? (
        <EmptyState
          title="No documents yet"
          description="Upload your first PDF, DOCX, TXT, or Markdown document above to get started."
        />
      ) : null}

      {!loading && documents.length > 0 ? (
        <DocumentTable documents={documents} onChanged={loadDocuments} />
      ) : null}
    </div>
  );
}
