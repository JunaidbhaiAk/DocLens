"use client";

import { FolderUp, Upload } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FileIcon } from "@/components/ui/FileIcon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { flattenFolderTree, getDescendantIds } from "./folderHelpers";
import { useWorkspace } from "./WorkspaceProvider";

export function WorkspaceDialogs() {
  const router = useRouter();
  const pathname = usePathname();
  const {
    tree,
    activeDialog,
    setActiveDialog,
    createFolder,
    renameFolder,
    moveFolder,
    deleteFolder,
    renameDocument,
    moveDocument,
    deleteDocument,
    uploadDocument,
  } = useWorkspace();

  const [nameInput, setNameInput] = useState("");
  const [selectedParentId, setSelectedParentId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const flatFolders = useMemo(
    () => (tree ? flattenFolderTree(tree.folders) : []),
    [tree],
  );

  useEffect(() => {
    if (!activeDialog) return;
    if (activeDialog.type === "new-folder") {
      setNameInput("");
    } else if (activeDialog.type === "rename-folder") {
      setNameInput(activeDialog.currentName);
    } else if (activeDialog.type === "rename-document") {
      setNameInput(activeDialog.currentTitle);
    } else if (activeDialog.type === "move-folder") {
      setSelectedParentId(activeDialog.currentParentId);
    } else if (activeDialog.type === "move-document") {
      setSelectedParentId(activeDialog.currentFolderId);
    } else if (activeDialog.type === "upload") {
      setSelectedParentId(activeDialog.folderId);
    }
  }, [activeDialog]);

  const close = () => {
    if (!submitting) setActiveDialog(null);
  };

  async function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    if (!activeDialog) return;
    setSubmitting(true);
    try {
      if (activeDialog.type === "new-folder") {
        await createFolder(nameInput.trim(), activeDialog.parentId);
      } else if (activeDialog.type === "rename-folder") {
        await renameFolder(activeDialog.id, nameInput.trim());
      } else if (activeDialog.type === "rename-document") {
        await renameDocument(activeDialog.id, nameInput.trim());
      } else if (activeDialog.type === "move-folder") {
        await moveFolder(activeDialog.id, selectedParentId);
      } else if (activeDialog.type === "move-document") {
        await moveDocument(activeDialog.id, selectedParentId);
      }
      setActiveDialog(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Action failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!activeDialog) return;
    setSubmitting(true);
    try {
      if (activeDialog.type === "delete-folder") {
        const deletedId = activeDialog.id;
        await deleteFolder(deletedId);
        setActiveDialog(null);
        if (pathname === `/folders/${deletedId}`) {
          router.push("/home");
        }
      } else if (activeDialog.type === "delete-document") {
        const deletedId = activeDialog.id;
        await deleteDocument(deletedId);
        setActiveDialog(null);
        if (pathname === `/documents/${deletedId}`) {
          router.push("/documents");
        }
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Delete failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUploadFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setSubmitting(true);
    try {
      for (const file of Array.from(files)) {
        await uploadDocument(file, selectedParentId);
      }
      setActiveDialog(null);
    } finally {
      setSubmitting(false);
    }
  }

  const moveDisabledIds = useMemo(() => {
    if (!tree || activeDialog?.type !== "move-folder") return new Set<string>();
    return getDescendantIds(tree.folders, activeDialog.id);
  }, [tree, activeDialog]);

  const movingFolderHeight = useMemo(() => {
    if (activeDialog?.type !== "move-folder") return 1;
    return flatFolders.find((f) => f.id === activeDialog.id)?.subtreeHeight ?? 1;
  }, [activeDialog, flatFolders]);

  return (
    <>
      <Dialog
        open={
          activeDialog?.type === "new-folder" ||
          activeDialog?.type === "rename-folder" ||
          activeDialog?.type === "rename-document"
        }
        onOpenChange={(open) => !open && close()}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {activeDialog?.type === "new-folder"
                ? activeDialog.parentName
                  ? `New subfolder in ${activeDialog.parentName}`
                  : "New folder"
                : activeDialog?.type === "rename-folder"
                  ? "Rename folder"
                  : "Rename document"}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleFormSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="workspace-name-input">Name</Label>
              <Input
                id="workspace-name-input"
                autoFocus
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder={
                  activeDialog?.type === "rename-document"
                    ? "Document title"
                    : "e.g. National Geographic"
                }
                disabled={submitting}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close} disabled={submitting}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting || !nameInput.trim()}>
                {submitting ? "Saving…" : activeDialog?.type === "new-folder" ? "Create" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeDialog?.type === "move-folder" || activeDialog?.type === "move-document"}
        onOpenChange={(open) => !open && close()}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {activeDialog?.type === "move-folder"
                ? `Move "${activeDialog.currentName}"`
                : activeDialog?.type === "move-document"
                  ? `Move "${activeDialog.currentTitle}"`
                  : "Move"}
            </DialogTitle>
            <DialogDescription>Choose a destination folder.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleFormSubmit} className="space-y-4">
            <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border p-1.5">
              <button
                type="button"
                onClick={() => setSelectedParentId(null)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors",
                  selectedParentId === null
                    ? "bg-primary/10 font-medium text-primary"
                    : "hover:bg-accent",
                )}
              >
                <FolderUp className="size-4 shrink-0 text-muted-foreground" />
                <span>{activeDialog?.type === "move-folder" ? "Top level" : "Unfiled"}</span>
              </button>
              {flatFolders.map((folder) => {
                const tooDeep =
                  activeDialog?.type === "move-folder" &&
                  folder.depth + movingFolderHeight > 3;
                const disabled = moveDisabledIds.has(folder.id) || tooDeep;
                return (
                  <button
                    key={folder.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => setSelectedParentId(folder.id)}
                    style={{ paddingLeft: `${folder.depth * 14 + 10}px` }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md py-1.5 pr-2.5 text-left text-sm transition-colors",
                      disabled && "cursor-not-allowed opacity-40",
                      selectedParentId === folder.id
                        ? "bg-primary/10 font-medium text-primary"
                        : !disabled && "hover:bg-accent",
                    )}
                  >
                    <FileIcon type="folder" size="sm" />
                    <span className="truncate">{folder.name}</span>
                  </button>
                );
              })}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close} disabled={submitting}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? "Moving…" : "Move here"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={activeDialog?.type === "upload"} onOpenChange={(open) => !open && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Upload documents</DialogTitle>
            <DialogDescription>
              PDF, DOCX, TXT, or Markdown files. They become searchable as soon as processing finishes.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="upload-folder-select">Destination folder</Label>
              <select
                id="upload-folder-select"
                value={selectedParentId ?? ""}
                onChange={(e) => setSelectedParentId(e.target.value || null)}
                disabled={submitting}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option value="">Unfiled (root)</option>
                {flatFolders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {"  ".repeat(f.depth - 1)}
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleUploadFiles(e.dataTransfer.files);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors",
                dragOver
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-muted-foreground/50 hover:bg-muted/30",
              )}
            >
              <Upload className="size-6 text-muted-foreground" />
              <div className="text-sm font-medium">
                {submitting ? "Uploading…" : "Drop files here or click to browse"}
              </div>
              <p className="text-xs text-muted-foreground">PDF, DOCX, TXT, MD supported</p>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                className="sr-only"
                onChange={(e) => void handleUploadFiles(e.target.files)}
              />
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={
          activeDialog?.type === "delete-folder" || activeDialog?.type === "delete-document"
        }
        onOpenChange={(open) => !open && close()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {activeDialog?.type === "delete-folder"
                ? `Delete folder "${activeDialog.name}"?`
                : activeDialog?.type === "delete-document"
                  ? `Delete "${activeDialog.title}"?`
                  : "Confirm delete"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {activeDialog?.type === "delete-folder"
                ? `This permanently deletes "${activeDialog.name}", ${activeDialog.subfolderCount} ${activeDialog.subfolderCount === 1 ? "subfolder" : "subfolders"}, and ${activeDialog.documentCount} ${activeDialog.documentCount === 1 ? "document" : "documents"} inside it, including all files and search chunks. Any chat answers citing those documents will be redacted.`
                : activeDialog?.type === "delete-document"
                  ? activeDialog.citedMessageCount > 0
                    ? `This document is cited in ${activeDialog.citedMessageCount} chat ${activeDialog.citedMessageCount === 1 ? "answer" : "answers"}. Deleting it removes every version and chunk permanently and redacts those answers.`
                    : "This permanently removes all versions, files, and search chunks for this document. This cannot be undone."
                  : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void handleConfirmDelete();
              }}
              disabled={submitting}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              {submitting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
