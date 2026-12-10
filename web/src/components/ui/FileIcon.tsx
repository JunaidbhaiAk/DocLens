"use client";

import { FileCode2, FileText, Folder, MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";

export type WorkspaceFileType = "pdf" | "docx" | "md" | "txt" | "folder" | "chat";

const FILE_ICON_MAP = {
  pdf: {
    Icon: FileText,
    colorClass: "text-red-500 dark:text-red-400",
  },
  docx: {
    Icon: FileText,
    colorClass: "text-blue-500 dark:text-blue-400",
  },
  md: {
    Icon: FileCode2,
    colorClass: "text-zinc-500 dark:text-zinc-400",
  },
  txt: {
    Icon: FileText,
    colorClass: "text-zinc-500 dark:text-zinc-400",
  },
  folder: {
    Icon: Folder,
    colorClass: "text-zinc-500 dark:text-zinc-400",
  },
  chat: {
    Icon: MessageSquare,
    colorClass: "text-zinc-500 dark:text-zinc-400",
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
  className?: string;
}

export function FileIcon({ type, className }: FileIconProps) {
  const { Icon, colorClass } = FILE_ICON_MAP[type];
  return <Icon className={cn("size-4 shrink-0", colorClass, className)} />;
}
