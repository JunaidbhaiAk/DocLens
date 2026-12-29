"use client";

import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { flattenFolderTree } from "@/components/workspace/folderHelpers";
import { useWorkspace } from "@/components/workspace/WorkspaceProvider";
import { formatDisplayName, formatFileExtension, formatRelativeDate } from "@/lib/format";
import type { DocumentListDto } from "@/lib/types";
import { StatusBadge } from "./StatusBadge";

interface DocumentTableProps {
  documents: DocumentListDto[];
  showFolder?: boolean;
}

export function DocumentTable({ documents, showFolder = false }: DocumentTableProps) {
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
    <div className="overflow-hidden rounded-[14px] border border-border bg-card shadow-xs">
      <div className="hidden items-center gap-3 border-b border-border bg-surface-subtle px-3.5 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground sm:flex">
        <span className="min-w-0 flex-1">Name</span>
        <span className="w-10 shrink-0">Type</span>
        <span className="w-14 shrink-0 text-right">Pages</span>
        <span className="hidden w-14 shrink-0 text-right md:block">Updated</span>
        <span className="w-7 shrink-0" />
      </div>
      <div className="divide-y divide-border">
        {documents.map((doc) => {
          const displayVersion = doc.pendingVersion ?? doc.currentVersion ?? doc.latestVersion;
          const folderName =
            showFolder && doc.folderId ? folderNameById.get(doc.folderId) : null;
          const displayName = formatDisplayName(doc.title);
          const extLabel = formatFileExtension(displayVersion?.mimeType);
          const pages = doc.currentVersion?.pageCount ?? displayVersion?.pageCount ?? null;

          return (
            <div
              key={doc.id}
              className="group flex h-11 items-center gap-3 px-3.5 text-[13px] transition-colors duration-[120ms] hover:bg-accent"
            >
              <Link
                href={`/documents/${doc.id}`}
                className="flex min-w-0 flex-1 items-center gap-2.5 focus-visible:outline-none"
              >
                <FileIcon type={mimeToFileType(displayVersion?.mimeType)} />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="truncate font-medium text-foreground">{displayName}</span>
                  </TooltipTrigger>
                  <TooltipContent>{doc.title}</TooltipContent>
                </Tooltip>
                <StatusBadge
                  status={displayVersion?.status ?? "QUEUED"}
                  stage={displayVersion?.stage ?? null}
                  runAfter={displayVersion?.runAfter ?? null}
                  errorMessage={displayVersion?.errorMessage ?? null}
                />
                {folderName ? (
                  <span className="hidden shrink-0 truncate rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground sm:inline">
                    {folderName}
                  </span>
                ) : null}
                {doc.watchOutCount > 0 ? (
                  <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground md:inline">
                    {doc.watchOutCount === 1 ? "1 watch-out" : `${doc.watchOutCount} watch-outs`}
                  </span>
                ) : null}
              </Link>

              <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">
                {extLabel}
              </span>

              <span className="hidden w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground sm:block">
                {pages !== null ? `${pages} pp` : "—"}
              </span>

              <span className="hidden w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground md:block">
                {formatRelativeDate(doc.updatedAt)}
              </span>

              <div className="flex w-7 shrink-0 items-center justify-end">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={`Actions for ${displayName}`}
                      className="flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-[120ms] hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 data-[state=open]:opacity-100"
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
