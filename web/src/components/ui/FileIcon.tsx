"use client";

import { FileCode2, FileText, Folder, MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";

export type WorkspaceFileType = "pdf" | "docx" | "md" | "txt" | "folder" | "chat";

const FILE_ICON_MAP = {
  pdf: {
    Icon: FileText,
    colorClass: "text-brand-strong",
  },
  docx: {
    Icon: FileText,
    colorClass: "text-chart-4",
  },
  md: {
    Icon: FileCode2,
    colorClass: "text-muted-foreground",
  },
  txt: {
    Icon: FileText,
    colorClass: "text-muted-foreground",
  },
  folder: {
    Icon: Folder,
    colorClass: "text-warn",
  },
  chat: {
    Icon: MessageSquare,
    colorClass: "text-foreground/70",
  },
} as const;

export function mimeToFileType(mimeType?: string | null): WorkspaceFileType {
  if (!mimeType) return "txt";
  if (mimeType.includes("pdf")) return "pdf";
  if (mimeType.includes("wordprocessingml") || mimeType.includes("docx")) return "docx";
  if (mimeType.includes("markdown")) return "md";
  return "txt";
}

interface FileIconProps {
  type: WorkspaceFileType;
  tile?: boolean;
  className?: string;
}

export function FileIcon({ type, tile = false, className }: FileIconProps) {
  const { Icon, colorClass } = FILE_ICON_MAP[type];
  if (!tile) {
    return <Icon className={cn("size-4 shrink-0", colorClass, className)} />;
  }
  return (
    <span className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-highlight/50", className)}>
      <Icon className={cn("size-4", colorClass)} />
    </span>
  );
}
