"use client";

import {
  FileText,
  FolderPlus,
  Home,
  LogOut,
  MessageSquare,
  Moon,
  PanelLeft,
  Search,
  Settings,
  Sun,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { FolderTreeItem, SidebarDocRow } from "./FolderTreeItem";
import { useWorkspace } from "./WorkspaceProvider";

function BrandMark() {
  return (
    <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-semibold text-primary-foreground shadow-xs">
      DL
    </span>
  );
}

function SidebarContent({
  collapsed = false,
  onNavigate,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  const {
    user,
    tree,
    loading,
    setSidebarCollapsed,
    setCommandOpen,
    setActiveDialog,
    logout,
  } = useWorkspace();

  const navItems = [
    { href: "/home", label: "Home", Icon: Home, active: pathname === "/home" },
    {
      href: "/documents",
      label: "All documents",
      Icon: FileText,
      active: pathname.startsWith("/documents"),
    },
    {
      href: "/chat",
      label: "Chats",
      Icon: MessageSquare,
      active: pathname.startsWith("/chat"),
    },
  ];

  if (collapsed) {
    return (
      <div className="flex h-full flex-col items-center justify-between py-3">
        <div className="flex flex-col items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Expand sidebar"
                onClick={() => setSidebarCollapsed(false)}
                className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
              >
                <PanelLeft className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Expand sidebar</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon"
                aria-label="Upload document"
                onClick={() => setActiveDialog({ type: "upload", folderId: null })}
              >
                <Upload className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Upload document</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Search workspace"
                onClick={() => setCommandOpen(true)}
              >
                <Search className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Search (⌘K)</TooltipContent>
          </Tooltip>

          <div className="my-1 h-px w-6 bg-sidebar-border" />

          {navItems.map(({ href, label, Icon, active }) => (
            <Tooltip key={href}>
              <TooltipTrigger asChild>
                <Link
                  href={href}
                  aria-label={label}
                  className={cn(
                    "flex size-9 items-center justify-center rounded-lg transition-colors",
                    active
                      ? "bg-primary/10 text-primary"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="right">{label}</TooltipContent>
            </Tooltip>
          ))}
        </div>

        <div className="flex flex-col items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                href="/settings"
                aria-label="Settings"
                className={cn(
                  "flex size-9 items-center justify-center rounded-lg transition-colors",
                  pathname === "/settings"
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                )}
              >
                <Settings className="size-4" />
              </Link>
            </TooltipTrigger>
            <TooltipContent side="right">Settings</TooltipContent>
          </Tooltip>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between px-3">
        <Link href="/home" onClick={onNavigate} className="flex items-center gap-2.5">
          <BrandMark />
          <span className="text-[15px] font-semibold tracking-tight">DocLens</span>
        </Link>
        <button
          type="button"
          aria-label="Collapse sidebar"
          onClick={() => setSidebarCollapsed(true)}
          className="hidden size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground lg:flex"
        >
          <PanelLeft className="size-4" />
        </button>
      </div>

      <div className="space-y-2 px-3 pb-3">
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            setCommandOpen(true);
          }}
          className="flex h-8 w-full items-center justify-between rounded-lg border border-sidebar-border bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:border-muted-foreground/40 hover:text-foreground"
        >
          <span className="flex items-center gap-2">
            <Search className="size-3.5" />
            Search…
          </span>
          <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <Button
            size="sm"
            className="h-8 text-xs"
            onClick={() => {
              onNavigate?.();
              setActiveDialog({ type: "upload", folderId: null });
            }}
          >
            <Upload className="size-3.5" />
            Upload
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            onClick={() => {
              onNavigate?.();
              setActiveDialog({ type: "new-folder", parentId: null });
            }}
          >
            <FolderPlus className="size-3.5" />
            Folder
          </Button>
        </div>
      </div>

      <nav className="space-y-0.5 px-2.5">
        {navItems.map(({ href, label, Icon, active }) => (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            className={cn(
              "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors",
              active
                ? "bg-primary/10 font-medium text-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
            )}
          >
            <Icon className={cn("size-4 shrink-0", active && "text-primary")} />
            <span>{label}</span>
          </Link>
        ))}
      </nav>

      <div className="mt-4 flex items-center justify-between px-4 pb-1.5">
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          Workspace
        </span>
        <button
          type="button"
          aria-label="New root folder"
          onClick={() => setActiveDialog({ type: "new-folder", parentId: null })}
          className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
        >
          <FolderPlus className="size-3.5" />
        </button>
      </div>

      <ScrollArea className="min-h-0 flex-1 px-2">
        {loading ? (
          <div className="space-y-2 px-2 py-1">
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-7 w-5/6" />
            <Skeleton className="h-7 w-4/5" />
          </div>
        ) : (
          <div className="space-y-0.5 pb-4">
            {tree?.folders.map((folder) => (
              <FolderTreeItem key={folder.id} folder={folder} onNavigate={onNavigate} />
            ))}
            {tree && tree.rootDocuments.length > 0 ? (
              <div className="pt-2">
                {tree.folders.length > 0 ? (
                  <p className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
                    Unfiled
                  </p>
                ) : null}
                {tree.rootDocuments.map((doc) => (
                  <SidebarDocRow
                    key={doc.id}
                    doc={doc}
                    indentPx={10}
                    onNavigate={onNavigate}
                  />
                ))}
              </div>
            ) : null}
            {tree && tree.folders.length === 0 && tree.rootDocuments.length === 0 ? (
              <p className="px-2.5 py-2 text-xs text-muted-foreground">
                No folders or documents yet.
              </p>
            ) : null}
          </div>
        )}
      </ScrollArea>

      <div className="shrink-0 border-t border-sidebar-border p-2.5">
        <div className="flex items-center justify-between gap-2 px-1.5 pb-2">
          <span className="truncate text-xs text-muted-foreground">{user?.email}</span>
          <button
            type="button"
            aria-label="Toggle theme"
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
          >
            {resolvedTheme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <Link
            href="/settings"
            onClick={onNavigate}
            className={cn(
              "flex h-8 items-center justify-center gap-1.5 rounded-md border border-sidebar-border text-xs font-medium transition-colors hover:bg-sidebar-accent",
              pathname === "/settings" && "border-primary/40 bg-primary/10 text-primary",
            )}
          >
            <Settings className="size-3.5" />
            Settings
          </Link>
          <button
            type="button"
            onClick={() => void logout()}
            className="flex h-8 items-center justify-center gap-1.5 rounded-md border border-sidebar-border text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
          >
            <LogOut className="size-3.5" />
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

export function Sidebar() {
  const { sidebarCollapsed, mobileSidebarOpen, setMobileSidebarOpen } = useWorkspace();

  return (
    <>
      <aside
        className={cn(
          "hidden h-screen shrink-0 border-r border-sidebar-border bg-sidebar transition-[width] duration-200 lg:sticky lg:top-0 lg:block",
          sidebarCollapsed ? "w-[56px]" : "w-[260px]",
        )}
      >
        <SidebarContent collapsed={sidebarCollapsed} />
      </aside>

      <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent side="left" className="w-[272px] bg-sidebar p-0">
          <SheetTitle className="sr-only">Workspace navigation</SheetTitle>
          <SidebarContent onNavigate={() => setMobileSidebarOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}
