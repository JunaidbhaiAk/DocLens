"use client";

import { MessageSquarePlus, Upload } from "lucide-react";
import { useMemo } from "react";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageHeader, useWorkspace } from "@/components/workspace/WorkspaceProvider";

export default function DocumentsPage() {
  const { allDocuments, loading, setActiveDialog, startChat } = useWorkspace();

  const headerActions = useMemo(
    () => (
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setActiveDialog({ type: "upload", folderId: null })}
        >
          <Upload className="size-3.5" />
          Upload
        </Button>
        <Button size="sm" onClick={() => void startChat({})}>
          <MessageSquarePlus className="size-3.5" />
          Ask workspace
        </Button>
      </div>
    ),
    [setActiveDialog, startChat],
  );

  usePageHeader(
    [{ label: "Home", href: "/home" }, { label: "All documents" }],
    headerActions,
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">All documents</h1>
          <p className="text-sm text-muted-foreground">
            {allDocuments.length} {allDocuments.length === 1 ? "document" : "documents"} across your
            workspace.
          </p>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2 rounded-xl border p-4">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : allDocuments.length === 0 ? (
        <EmptyState
          title="No documents yet"
          description="Upload a PDF, DOCX, Markdown, or TXT document to start querying with inline citations."
          actionLabel="Upload document"
          onAction={() => setActiveDialog({ type: "upload", folderId: null })}
        />
      ) : (
        <DocumentTable documents={allDocuments} />
      )}
    </div>
  );
}
