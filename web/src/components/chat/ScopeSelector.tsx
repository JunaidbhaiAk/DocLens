"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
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
import type { DocumentListDto } from "@/lib/types";

interface ScopeSelectorProps {
  documents: DocumentListDto[];
  selectedIds: string[];
  disabled?: boolean;
  onChangeScope: (nextIds: string[]) => Promise<void> | void;
}

export function ScopeSelector({
  documents,
  selectedIds,
  disabled,
  onChangeScope,
}: ScopeSelectorProps) {
  const readyDocs = documents.filter((d) => d.currentVersion !== null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(selectedIds);
  const [saving, setSaving] = useState(false);

  function openDialog() {
    setDraft(selectedIds);
    setOpen(true);
  }

  function toggleDoc(docId: string) {
    setDraft((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId],
    );
  }

  async function saveScope(nextIds: string[]) {
    setSaving(true);
    try {
      await onChangeScope(nextIds);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  const label =
    selectedIds.length === 0
      ? "All documents"
      : `${selectedIds.length} ${selectedIds.length === 1 ? "document" : "documents"} selected`;

  return (
    <div className="flex items-center justify-between gap-3 border-b bg-card px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Scope:</span>
        <Badge variant="secondary">{label}</Badge>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={openDialog}>
            Change scope
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Select document scope</DialogTitle>
            <DialogDescription>
              Search all ready documents, or restrict answers to selected ones.
            </DialogDescription>
          </DialogHeader>

          <div className="my-3 max-h-64 space-y-2 overflow-y-auto">
            {readyDocs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No ready documents yet.</p>
            ) : (
              readyDocs.map((doc) => {
                const checked = draft.includes(doc.id);
                return (
                  <label
                    key={doc.id}
                    className="flex cursor-pointer items-center gap-2.5 rounded border px-3 py-2 text-sm hover:bg-muted/40"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDoc(doc.id)}
                      className="h-4 w-4"
                    />
                    <span className="truncate font-medium">{doc.title}</span>
                  </label>
                );
              })
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => void saveScope([])}
            >
              All documents
            </Button>
            <Button type="button" disabled={saving} onClick={() => void saveScope(draft)}>
              {saving ? "Saving..." : "Apply scope"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
