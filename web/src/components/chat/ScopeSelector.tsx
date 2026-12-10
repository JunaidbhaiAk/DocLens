"use client";

import { ChevronDown, Globe } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { flattenFolderTree } from "@/components/workspace/folderHelpers";
import { useWorkspace } from "@/components/workspace/WorkspaceProvider";
import type { DocumentListDto } from "@/lib/types";

interface ScopeSelectorProps {
  documents: DocumentListDto[];
  selectedIds: string[];
  folderId: string | null;
  folderName: string | null;
  disabled?: boolean;
  onChangeScope: (next: { scopeDocumentIds: string[]; folderId: string | null }) => Promise<void> | void;
}

export function ScopeSelector({
  documents,
  selectedIds,
  folderId,
  folderName,
  disabled,
  onChangeScope,
}: ScopeSelectorProps) {
  const { tree } = useWorkspace();
  const readyDocs = documents.filter((d) => d.currentVersion !== null);
  const flatFolders = useMemo(() => (tree ? flattenFolderTree(tree.folders) : []), [tree]);

  const [open, setOpen] = useState(false);
  const [draftDocIds, setDraftDocIds] = useState<string[]>(selectedIds);
  const [draftFolderId, setDraftFolderId] = useState<string | null>(folderId);
  const [saving, setSaving] = useState(false);

  function openDialog() {
    setDraftDocIds(selectedIds);
    setDraftFolderId(folderId);
    setOpen(true);
  }

  function toggleDoc(docId: string) {
    setDraftFolderId(null);
    setDraftDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId],
    );
  }

  async function saveScope(next: { scopeDocumentIds: string[]; folderId: string | null }) {
    setSaving(true);
    try {
      await onChangeScope(next);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  const label = folderName
    ? `Folder: ${folderName}`
    : selectedIds.length === 0
      ? "All documents"
      : `${selectedIds.length} ${selectedIds.length === 1 ? "document" : "documents"}`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={openDialog}
          className="h-8 gap-1.5 rounded-full px-3 text-xs font-medium"
        >
          {folderId ? (
            <FileIcon type="folder" size="sm" />
          ) : (
            <Globe className="size-3.5 text-muted-foreground" />
          )}
          <span className="max-w-[160px] truncate">{label}</span>
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Search scope</DialogTitle>
          <DialogDescription>
            Ask across your whole workspace, a specific folder subtree, or chosen documents.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {flatFolders.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Folders
              </p>
              <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border p-1.5">
                {flatFolders.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setDraftFolderId(f.id);
                      setDraftDocIds([]);
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors ${
                      draftFolderId === f.id
                        ? "bg-primary/10 font-medium text-primary"
                        : "hover:bg-accent"
                    }`}
                  >
                    <FileIcon type="folder" size="sm" />
                    <span className="truncate">{f.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Documents
            </p>
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-1.5">
              {readyDocs.length === 0 ? (
                <p className="px-2 py-2 text-sm text-muted-foreground">No ready documents yet.</p>
              ) : (
                readyDocs.map((doc) => {
                  const checked = draftDocIds.includes(doc.id);
                  return (
                    <label
                      key={doc.id}
                      className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm hover:bg-accent"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDoc(doc.id)}
                        className="h-4 w-4 rounded accent-primary"
                      />
                      <FileIcon
                        type={mimeToFileType((doc.currentVersion ?? doc.latestVersion)?.mimeType)}
                        size="sm"
                      />
                      <span className="truncate font-medium">{doc.title}</span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => void saveScope({ scopeDocumentIds: [], folderId: null })}
          >
            All documents
          </Button>
          <Button
            type="button"
            disabled={saving}
            onClick={() =>
              void saveScope({
                scopeDocumentIds: draftFolderId ? [] : draftDocIds,
                folderId: draftFolderId,
              })
            }
          >
            {saving ? "Saving…" : "Apply scope"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
