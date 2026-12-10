"use client";

import { useState } from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/documents/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ApiError, apiDelete } from "@/lib/api";
import type { DocumentVersionDetailDto } from "@/lib/types";

interface VersionListProps {
  documentId: string;
  currentVersionId: string | null;
  versions: DocumentVersionDetailDto[];
  onChanged: () => Promise<void> | void;
}

export function VersionList({
  documentId,
  currentVersionId,
  versions,
  onChanged,
}: VersionListProps) {
  const [deleteTarget, setDeleteTarget] = useState<DocumentVersionDetailDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function handleConfirmDelete() {
    if (!deleteTarget) {
      return;
    }
    setDeleting(true);
    try {
      await apiDelete<void>(`/documents/${documentId}/versions/${deleteTarget.id}`);
      toast.success(`Deleted v${deleteTarget.versionNumber}`);
      setDeleteTarget(null);
      await onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to delete version.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Versions</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="divide-y">
            {versions.map((ver) => {
              const canDelete =
                ver.id !== currentVersionId &&
                (ver.status === "SUPERSEDED" || ver.status === "FAILED");

              return (
                <div key={ver.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-medium">v{ver.versionNumber}</span>
                    <StatusBadge version={ver} />
                    {ver.id === currentVersionId ? <Badge variant="outline">Current</Badge> : null}
                    {ver.pageCount !== null ? (
                      <span className="text-xs text-muted-foreground">{ver.pageCount} pages</span>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-xs text-muted-foreground">
                      {new Date(ver.createdAt).toLocaleString()}
                    </span>
                    <a
                      href={`/api/documents/${documentId}/versions/${ver.id}/file`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-medium underline underline-offset-4 hover:text-foreground"
                    >
                      File
                    </a>
                    {canDelete ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setDeleteTarget(ver)}
                      >
                        Delete
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={`Delete version v${deleteTarget?.versionNumber ?? ""}?`}
        description={`Deletes v${deleteTarget?.versionNumber ?? ""}. ${deleteTarget?.citedMessageCount ?? 0} chat ${(deleteTarget?.citedMessageCount ?? 0) === 1 ? "answer" : "answers"} that used this version will be removed.`}
        busy={deleting}
        onConfirm={handleConfirmDelete}
      />
    </>
  );
}
