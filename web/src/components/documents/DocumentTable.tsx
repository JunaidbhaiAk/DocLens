"use client";

import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { flattenFolderTree } from "@/components/workspace/folderHelpers";
import { useWorkspace } from "@/components/workspace/WorkspaceProvider";
import type { DocumentListDto } from "@/lib/types";
import { StatusBadge } from "./StatusBadge";

interface DocumentTableProps {
  documents: DocumentListDto[];
}

export function DocumentTable({ documents }: DocumentTableProps) {
  const { tree, setActiveDialog, startChat } = useWorkspace();

  const folderNameById = useMemo(() => {
    const map = new Map<string, string>();
    if (!tree) return map;
    for (const f of flattenFolderTree(tree.folders)) {
      map.set(f.id, f.name);
    }
    return map;
  }, [tree]);

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="divide-y">
        {documents.map((doc) => {
          const displayVersion = doc.pendingVersion ?? doc.currentVersion ?? doc.latestVersion;
          const folderName = doc.folderId ? folderNameById.get(doc.folderId) : null;

          return (
            <div
              key={doc.id}
              className="group flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/40"
            >
              <Link href={`/documents/${doc.id}`} className="flex min-w-0 flex-1 items-center gap-3">
                <FileIcon type={mimeToFileType(displayVersion?.mimeType)} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium">{doc.title}</span>
                    {folderName && doc.folderId ? (
                      <Badge variant="outline" className="text-[11px] font-normal">
                        {folderName}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {displayVersion ? `v${displayVersion.versionNumber}` : "—"} · Updated{" "}
                    {new Date(doc.updatedAt).toLocaleDateString()}
                  </p>
                </div>
              </Link>

              <div className="flex items-center gap-3">
                <StatusBadge
                  status={displayVersion?.status ?? "QUEUED"}
                  stage={displayVersion?.stage ?? null}
                />

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={`Actions for ${doc.title}`}
                      className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <MoreHorizontal className="size-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuItem
                      disabled={!doc.currentVersion}
                      onClick={() => void startChat({ scopeDocumentIds: [doc.id] })}
                    >
                      Chat with document
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() =>
                        setActiveDialog({
                          type: "rename-document",
                          id: doc.id,
                          currentTitle: doc.title,
                        })
                      }
                    >
                      Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() =>
                        setActiveDialog({
                          type: "move-document",
                          id: doc.id,
                          currentTitle: doc.title,
                          currentFolderId: doc.folderId,
                        })
                      }
                    >
                      Move to folder
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() =>
                        setActiveDialog({
                          type: "delete-document",
                          id: doc.id,
                          title: doc.title,
                          citedMessageCount: doc.citedMessageCount,
                        })
                      }
                    >
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
