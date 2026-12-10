"use client";

import Link from "next/link";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/documents/StatusBadge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, apiDelete, apiPatch, apiUpload } from "@/lib/api";
import type { DocumentListDto } from "@/lib/types";
import { validateClientUploadFile } from "@/lib/uploadLimits";

interface DocumentTableProps {
  documents: DocumentListDto[];
  onChanged: () => Promise<void> | void;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString();
}

export function DocumentTable({ documents, onChanged }: DocumentTableProps) {
  const versionInputRef = useRef<HTMLInputElement | null>(null);
  const [targetDocId, setTargetDocId] = useState<string | null>(null);
  const [uploadingVersionDocId, setUploadingVersionDocId] = useState<string | null>(null);
  const [renameDoc, setRenameDoc] = useState<DocumentListDto | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [deleteDoc, setDeleteDoc] = useState<DocumentListDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  function triggerNewVersion(docId: string) {
    setTargetDocId(docId);
    setActionError(null);
    versionInputRef.current?.click();
  }

  async function handleVersionFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const docId = targetDocId;
    event.target.value = "";
    setTargetDocId(null);

    if (!file || !docId) {
      return;
    }

    const validationError = validateClientUploadFile(file);
    if (validationError) {
      setActionError(validationError);
      return;
    }

    setUploadingVersionDocId(docId);
    setActionError(null);
    try {
      await apiUpload<DocumentListDto>(`/documents/${docId}/versions`, file);
      toast.success(`Uploaded new version from "${file.name}"`);
      await onChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Failed to upload new version.");
    } finally {
      setUploadingVersionDocId(null);
    }
  }

  function openRename(doc: DocumentListDto) {
    setRenameDoc(doc);
    setRenameTitle(doc.title);
    setActionError(null);
  }

  async function handleRenameSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renameDoc) {
      return;
    }

    setRenaming(true);
    setActionError(null);
    try {
      await apiPatch<DocumentListDto>(`/documents/${renameDoc.id}`, { title: renameTitle });
      toast.success("Document renamed");
      setRenameDoc(null);
      await onChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Failed to rename document.");
    } finally {
      setRenaming(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteDoc) {
      return;
    }
    setDeleting(true);
    setActionError(null);
    try {
      await apiDelete<void>(`/documents/${deleteDoc.id}`);
      toast.success(`Deleted "${deleteDoc.title}"`);
      setDeleteDoc(null);
      await onChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Failed to delete document.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-3">
      <input
        ref={versionInputRef}
        type="file"
        accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
        className="sr-only"
        aria-label="Upload new document version"
        onChange={handleVersionFileChange}
      />

      {actionError ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {actionError}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-muted/40 text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">Title</th>
              <th className="px-4 py-3 font-medium">Version</th>
              <th className="px-4 py-3 font-medium">Pages</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Updated</th>
              <th className="px-4 py-3 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {documents.map((doc) => {
              const displayVersion = doc.latestVersion ?? doc.currentVersion;
              const isInFlight = doc.pendingVersion !== null;
              const isUploadingThis = uploadingVersionDocId === doc.id;
              const failedWhileLive =
                doc.latestVersion?.status === "FAILED" &&
                doc.currentVersion !== null &&
                doc.currentVersion.id !== doc.latestVersion.id;

              return (
                <tr key={doc.id} className="hover:bg-muted/20">
                  <td className="px-4 py-3 font-medium">
                    <Link href={`/documents/${doc.id}`} className="hover:underline">
                      {doc.title}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {displayVersion ? `v${displayVersion.versionNumber}` : "—"}
                    {failedWhileLive ? (
                      <span className="ml-2 text-xs text-muted-foreground">
                        (v{doc.currentVersion?.versionNumber} live)
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {doc.currentVersion?.pageCount ?? displayVersion?.pageCount ?? "—"}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge version={displayVersion} />
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{formatDate(doc.updatedAt)}</td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-2">
                      <Button asChild variant="ghost" size="sm">
                        <Link href={`/documents/${doc.id}`}>Open</Link>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isInFlight || isUploadingThis}
                        onClick={() => triggerNewVersion(doc.id)}
                      >
                        {isUploadingThis ? "Uploading..." : "New version"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => openRename(doc)}
                      >
                        Rename
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setDeleteDoc(doc)}
                      >
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Dialog
        open={renameDoc !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRenameDoc(null);
            setActionError(null);
          }
        }}
      >
        <DialogContent>
          <form onSubmit={handleRenameSubmit}>
            <DialogHeader>
              <DialogTitle>Rename document</DialogTitle>
              <DialogDescription>Update the display title for this document.</DialogDescription>
            </DialogHeader>
            <div className="my-4 space-y-2">
              <Label htmlFor="rename-document-title">Title</Label>
              <Input
                id="rename-document-title"
                value={renameTitle}
                onChange={(e) => setRenameTitle(e.target.value)}
                required
                maxLength={200}
                disabled={renaming}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameDoc(null)}
                disabled={renaming}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={renaming}>
                {renaming ? "Saving..." : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteDoc !== null}
        onOpenChange={(open) => !open && setDeleteDoc(null)}
        title={`Delete "${deleteDoc?.title ?? ""}"?`}
        description={`Deletes ${deleteDoc?.versionCount ?? 0} ${(deleteDoc?.versionCount ?? 0) === 1 ? "version" : "versions"}. ${deleteDoc?.citedMessageCount ?? 0} chat ${(deleteDoc?.citedMessageCount ?? 0) === 1 ? "answer" : "answers"} that used this document will be removed.`}
        busy={deleting}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
