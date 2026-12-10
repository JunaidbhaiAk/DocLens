"use client";

import { Upload } from "lucide-react";
import { useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ApiError, apiUpload } from "@/lib/api";
import type { DocumentListDto } from "@/lib/types";

const ALLOWED_EXTENSIONS = new Set([".pdf", ".docx", ".txt", ".md"]);
const MAX_FILE_BYTES = 25 * 1024 * 1024;

interface UploadDropzoneProps {
  existingDocuments: DocumentListDto[];
  onUploaded: () => Promise<void> | void;
}

interface ConflictPrompt {
  file: File;
  existingDoc: DocumentListDto;
  resolve: (choice: "version" | "new" | "skip") => void;
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

function stripExtension(name: string): string {
  const idx = name.lastIndexOf(".");
  return (idx > 0 ? name.slice(0, idx) : name).trim();
}

function validateClientFile(file: File): string | null {
  if (file.size === 0) {
    return `"${file.name}" is empty (0 bytes).`;
  }
  if (file.size > MAX_FILE_BYTES) {
    return `"${file.name}" exceeds the 25 MB upload limit.`;
  }
  const ext = getFileExtension(file.name);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return `"${file.name}" is unsupported. Use PDF, DOCX, TXT, or MD.`;
  }
  return null;
}

export function UploadDropzone({ existingDocuments, onUploaded }: UploadDropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictPrompt | null>(null);

  function askVersionOrNew(file: File, existingDoc: DocumentListDto) {
    return new Promise<"version" | "new" | "skip">((resolve) => {
      setConflict({ file, existingDoc, resolve });
    });
  }

  async function processFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0 || uploading) {
      return;
    }

    const files = Array.from(fileList);
    setError(null);
    setUploading(true);

    try {
      for (const file of files) {
        const validationError = validateClientFile(file);
        if (validationError) {
          setError(validationError);
          continue;
        }

        const baseTitle = stripExtension(file.name).toLowerCase();
        const match = existingDocuments.find(
          (doc) => doc.title.trim().toLowerCase() === baseTitle,
        );

        let targetPath = "/documents";
        if (match) {
          const choice = await askVersionOrNew(file, match);
          if (choice === "skip") {
            continue;
          }
          if (choice === "version") {
            targetPath = `/documents/${match.id}/versions`;
          }
        }

        try {
          await apiUpload<DocumentListDto>(targetPath, file);
          toast.success(`Uploaded "${file.name}"`);
        } catch (err) {
          const message = err instanceof ApiError ? err.message : `Failed to upload "${file.name}".`;
          setError(message);
        }
      }
      await onUploaded();
    } finally {
      setUploading(false);
      if (inputRef.current) {
        inputRef.current.value = "";
      }
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    void processFiles(event.dataTransfer.files);
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    void processFiles(event.target.files);
  }

  function resolveConflict(choice: "version" | "new" | "skip") {
    if (!conflict) {
      return;
    }
    const resolver = conflict.resolve;
    setConflict(null);
    resolver(choice);
  }

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors ${
          dragging ? "border-primary bg-primary/5" : "border-border bg-card"
        }`}
      >
        <Upload className="mb-3 h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <p className="text-sm font-medium">Drop PDF, DOCX, TXT, or MD files here</p>
        <p className="mt-1 text-xs text-muted-foreground">Up to 25 MB per file.</p>
        <input
          ref={inputRef}
          id="document-upload-input"
          type="file"
          multiple
          accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
          className="sr-only"
          onChange={handleChange}
          disabled={uploading}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
        >
          {uploading ? "Uploading..." : "Choose files"}
        </Button>
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}

      <Dialog
        open={conflict !== null}
        onOpenChange={(open) => {
          if (!open) {
            resolveConflict("skip");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Matching document found</DialogTitle>
            <DialogDescription>
              Upload &ldquo;{conflict?.file.name}&rdquo; as a new version of &ldquo;
              {conflict?.existingDoc.title}&rdquo;?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" onClick={() => resolveConflict("skip")}>
              Cancel
            </Button>
            <Button type="button" variant="secondary" onClick={() => resolveConflict("new")}>
              Separate document
            </Button>
            <Button type="button" onClick={() => resolveConflict("version")}>
              Upload as new version
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
