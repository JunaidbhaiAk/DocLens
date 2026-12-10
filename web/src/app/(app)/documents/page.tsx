"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { UploadDropzone } from "@/components/documents/UploadDropzone";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading documents...</p>
      ) : null}

      {!loading && error ? (
        <Card className="border-destructive/40">
          <CardContent className="flex items-center justify-between gap-4 py-4">
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => void loadDocuments()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {!loading && !error && documents.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center">
            <p className="text-sm font-medium">No documents yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Upload your first document above to get started.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {!loading && documents.length > 0 ? (
        <DocumentTable documents={documents} onChanged={loadDocuments} />
      ) : null}
    </div>
  );
}
