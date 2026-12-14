"use client";

import { ChevronRight, Loader2, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDisplayName } from "@/lib/format";
import type { DocumentListDto, WorkspaceFolderNode } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useWorkspace } from "./WorkspaceProvider";

export function SidebarDocRow({
  doc,
  indentPx = 22,
  onNavigate,
}: {
  doc: DocumentListDto;
  indentPx?: number;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const { setActiveDialog, startChat } = useWorkspace();
  const version = doc.currentVersion ?? doc.latestVersion;
  const active = pathname === `/documents/${doc.id}`;
  const isPending = doc.pendingVersion !== null;
  const displayName = formatDisplayName(doc.title);

  return (
    <div
      style={{ paddingLeft: `${indentPx}px` }}
      className={cn(
        "group flex h-8 items-center gap-2 rounded-[10px] pr-1 text-[13px] transition-colors duration-[120ms]",
        active
          ? "bg-card font-semibold text-foreground shadow-[inset_3px_0_0_var(--brand)]"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href={`/documents/${doc.id}`}
            onClick={onNavigate}
            className="flex min-w-0 flex-1 items-center gap-2"
          >
            <FileIcon type={mimeToFileType(version?.mimeType)} />
            <span className="truncate">{displayName}</span>
            {version && version.versionNumber > 1 ? (
              <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">
                v{version.versionNumber}
              </span>
            ) : null}
            {isPending ? (
              <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
            ) : null}
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">{doc.title}</TooltipContent>
      </Tooltip>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Actions for ${displayName}`}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity duration-[120ms] hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal className="size-3.5" />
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
  );
}

export function FolderTreeItem({
  folder,
  depth = 1,
  onNavigate,
}: {
  folder: WorkspaceFolderNode;
  depth?: number;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const { setActiveDialog, startChat } = useWorkspace();
  const [open, setOpen] = useState(depth === 1);
  const active = pathname === `/folders/${folder.id}`;
  const hasItems = folder.children.length > 0 || folder.documents.length > 0;
  const padLeft = (depth - 1) * 12 + 6;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div
        style={{ paddingLeft: `${padLeft}px` }}
        className={cn(
          "group flex h-8 items-center gap-1 rounded-[10px] pr-1 text-[13px] transition-colors duration-[120ms]",
          active
            ? "bg-card font-semibold text-foreground shadow-[inset_3px_0_0_var(--brand)]"
            : "text-muted-foreground hover:bg-accent hover:text-foreground",
        )}
      >
        <CollapsibleTrigger asChild>
          <button
            type="button"
            aria-label={open ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
            className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-accent",
              !hasItems && "opacity-35",
            )}
          >
            <ChevronRight
              className={cn(
                "size-3.5 transition-transform duration-[120ms]",
                open && "rotate-90",
              )}
            />
          </button>
        </CollapsibleTrigger>

        <Link
          href={`/folders/${folder.id}`}
          onClick={onNavigate}
          className="flex min-w-0 flex-1 items-center gap-2"
        >
          <FileIcon type="folder" />
          <span className="truncate">{folder.name}</span>
          {folder.documentCount > 0 ? (
            <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
              {folder.documentCount}
            </span>
          ) : null}
        </Link>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Actions for folder ${folder.name}`}
              className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity duration-[120ms] hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem
              onClick={() => setActiveDialog({ type: "upload", folderId: folder.id })}
            >
              Upload here
            </DropdownMenuItem>
            {depth < 3 ? (
              <DropdownMenuItem
                onClick={() =>
                  setActiveDialog({
                    type: "new-folder",
                    parentId: folder.id,
                    parentName: folder.name,
                  })
                }
              >
                New subfolder
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={() => void startChat({ folderId: folder.id })}>
              Ask folder
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() =>
                setActiveDialog({
                  type: "rename-folder",
                  id: folder.id,
                  currentName: folder.name,
                })
              }
            >
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                setActiveDialog({
                  type: "move-folder",
                  id: folder.id,
                  currentName: folder.name,
                  currentParentId: folder.parentId,
                })
              }
            >
              Move
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() =>
                setActiveDialog({
                  type: "delete-folder",
                  id: folder.id,
                  name: folder.name,
                  documentCount: folder.documentCount,
                  subfolderCount: folder.subfolderCount,
                })
              }
            >
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <CollapsibleContent className="space-y-0.5 pt-0.5">
        {folder.children.map((child) => (
          <FolderTreeItem
            key={child.id}
            folder={child}
            depth={depth + 1}
            onNavigate={onNavigate}
          />
        ))}
        {folder.documents.map((doc) => (
          <SidebarDocRow
            key={doc.id}
            doc={doc}
            indentPx={depth * 12 + 20}
            onNavigate={onNavigate}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
