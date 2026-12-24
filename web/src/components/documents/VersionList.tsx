"use client";

import { GitCompareArrows, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/documents/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ApiError, apiDelete } from "@/lib/api";
import { fileBlockedReason } from "@/lib/fileScan";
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
      <Card className="rounded-[14px] shadow-none">
        <CardHeader>
          <CardTitle className="text-[15px] font-semibold">Versions</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="divide-y divide-border">
            {versions.map((ver) => {
              const isCurrent = ver.id === currentVersionId;
              const canDelete =
                !isCurrent && (ver.status === "SUPERSEDED" || ver.status === "FAILED");

              return (
                <div
                  key={ver.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-semibold tabular-nums">v{ver.versionNumber}</span>
                    {isCurrent ? (
                      <Badge variant="verified">Live</Badge>
                    ) : (
                      <StatusBadge version={ver} hideReady />
                    )}
                    {ver.pageCount !== null ? (
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {ver.pageCount} pages
                      </span>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {new Date(ver.createdAt).toLocaleString()}
                    </span>
                    {ver.changeSummary ? (
                      <Button asChild variant="outline" size="xs">
                        <Link href={`/documents/${documentId}/versions/${ver.id}/changes`}>
                          <GitCompareArrows className="size-3" />
                          What changed
                        </Link>
                      </Button>
                    ) : null}
                    {fileBlockedReason(ver) ? null : (
                      <a
                        href={`/api/documents/${documentId}/versions/${ver.id}/file`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-medium text-brand-strong underline-offset-4 hover:underline"
                      >
                        File
                      </a>
                    )}
                    {canDelete ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            aria-label={`Actions for version v${ver.versionNumber}`}
                            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <MoreHorizontal className="size-4" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => setDeleteTarget(ver)}
                          >
                            Delete version
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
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
