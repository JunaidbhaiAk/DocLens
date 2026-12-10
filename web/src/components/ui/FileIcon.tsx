"use client";

import { FileCode2, FileText, Folder, MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";

export type WorkspaceFileType = "pdf" | "docx" | "md" | "txt" | "folder" | "chat";

const FILE_ICON_MAP = {
  pdf: {
    Icon: FileText,
    classes: "bg-rose-500/10 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400",
  },
  docx: {
    Icon: FileText,
    classes: "bg-blue-500/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400",
  },
  md: {
    Icon: FileCode2,
    classes: "bg-indigo-500/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400",
  },
  txt: {
    Icon: FileText,
    classes: "bg-zinc-500/10 text-zinc-600 dark:bg-zinc-400/15 dark:text-zinc-300",
  },
  folder: {
    Icon: Folder,
    classes: "bg-amber-500/10 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400",
  },
  chat: {
    Icon: MessageSquare,
    classes: "bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400",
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
  size?: "sm" | "md" | "lg";
  className?: string;
}

export function FileIcon({ type, size = "md", className }: FileIconProps) {
  const { Icon, classes } = FILE_ICON_MAP[type];
  const boxSize =
    size === "sm" ? "size-6 rounded-md" : size === "lg" ? "size-9 rounded-xl" : "size-7 rounded-lg";
  const iconSize = size === "sm" ? "size-3.5" : size === "lg" ? "size-[18px]" : "size-4";

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        boxSize,
        classes,
        className,
      )}
    >
      <Icon className={iconSize} />
    </span>
  );
}
