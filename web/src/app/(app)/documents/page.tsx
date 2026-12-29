"use client";

import { Upload } from "lucide-react";
import { useMemo } from "react";
import { DocumentTable } from "@/components/documents/DocumentTable";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageHeader, useWorkspace } from "@/components/workspace/WorkspaceProvider";

export default function DocumentsPage() {
  const { allDocuments, loading, setActiveDialog } = useWorkspace();

  const headerActions = useMemo(
    () =>
      allDocuments.length > 0 ? (
        <Button
          variant="brand"
          size="sm"
          onClick={() => setActiveDialog({ type: "upload", folderId: null })}
        >
          <Upload className="size-3.5" />
          Upload
        </Button>
      ) : null,
    [allDocuments.length, setActiveDialog],
  );

  usePageHeader(
    [{ label: "Home", href: "/home" }, { label: "Documents" }],
    headerActions,
  );

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex items-baseline justify-between">
        <h1 className="font-serif text-[26px] font-medium tracking-[-0.02em]">Documents</h1>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {allDocuments.length} {allDocuments.length === 1 ? "item" : "items"}
        </span>
      </div>

      {loading ? (
        <div className="space-y-1.5 rounded-lg border border-border p-3">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : allDocuments.length === 0 ? (
        <EmptyState
          title="No documents yet"
          actionLabel="Upload"
          onAction={() => setActiveDialog({ type: "upload", folderId: null })}
        />
      ) : (
        <DocumentTable documents={allDocuments} showFolder />
      )}
    </div>
  );
}
