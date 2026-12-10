"use client";

import { ChevronDown, Globe } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { flattenFolderTree } from "@/components/workspace/folderHelpers";
import { useWorkspace } from "@/components/workspace/WorkspaceProvider";
import { formatDisplayName } from "@/lib/format";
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
    ? folderName
    : selectedIds.length === 0
      ? "All documents"
      : `${selectedIds.length} ${selectedIds.length === 1 ? "doc" : "docs"}`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={openDialog}
          className="h-8 gap-1.5 px-2.5 text-xs font-medium"
        >
          {folderId ? (
            <FileIcon type="folder" />
          ) : (
            <Globe className="size-3.5 text-muted-foreground" />
          )}
          <span className="max-w-[160px] truncate">{label}</span>
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Scope</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {flatFolders.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Folders</p>
              <div className="max-h-36 space-y-0.5 overflow-y-auto rounded-lg border border-border p-1">
                {flatFolders.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setDraftFolderId(f.id);
                      setDraftDocIds([]);
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors duration-[120ms] ${
                      draftFolderId === f.id
                        ? "bg-indigo-50 font-medium text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400"
                        : "hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                    }`}
                  >
                    <FileIcon type="folder" />
                    <span className="truncate">{f.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Documents</p>
            <div className="max-h-48 space-y-0.5 overflow-y-auto rounded-lg border border-border p-1">
              {readyDocs.length === 0 ? (
                <p className="px-2 py-2 text-xs text-muted-foreground">No ready documents</p>
              ) : (
                readyDocs.map((doc) => {
                  const checked = draftDocIds.includes(doc.id);
                  return (
                    <label
                      key={doc.id}
                      className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDoc(doc.id)}
                        className="size-3.5 rounded accent-zinc-900 dark:accent-zinc-100"
                      />
                      <FileIcon
                        type={mimeToFileType((doc.currentVersion ?? doc.latestVersion)?.mimeType)}
                      />
                      <span className="truncate font-medium">{formatDisplayName(doc.title)}</span>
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
            size="sm"
            disabled={saving}
            onClick={() => void saveScope({ scopeDocumentIds: [], folderId: null })}
          >
            All documents
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving}
            onClick={() =>
              void saveScope({
                scopeDocumentIds: draftFolderId ? [] : draftDocIds,
                folderId: draftFolderId,
              })
            }
          >
            {saving ? "Saving…" : "Apply"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
