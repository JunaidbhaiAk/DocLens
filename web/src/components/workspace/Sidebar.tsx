"use client";

import {
  CalendarDays,
  Check,
  ChevronDown,
  FileText,
  FolderPlus,
  Home,
  Lock,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { FolderTreeItem, SidebarDocRow } from "./FolderTreeItem";
import { useWorkspace } from "./WorkspaceProvider";

function BrandMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-[18px] w-3 shrink-0 -skew-x-[14deg] rounded-[3px] bg-brand"
    />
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
  const { theme, setTheme } = useTheme();
  const {
    user,
    tree,
    loading,
    setSidebarCollapsed,
    setCommandOpen,
    setActiveDialog,
    startChat,
    logout,
  } = useWorkspace();

  const navItems = [
    { href: "/home", label: "Home", Icon: Home, active: pathname === "/home" },
    {
      href: "/documents",
      label: "Documents",
      Icon: FileText,
      active: pathname.startsWith("/documents"),
    },
    {
      href: "/dates",
      label: "Dates",
      Icon: CalendarDays,
      active: pathname.startsWith("/dates"),
    },
    {
      href: "/chat",
      label: "Chats",
      Icon: MessageSquare,
      active: pathname === "/chat",
    },
  ];

  const userInitial = (user?.email[0] ?? "U").toUpperCase();
  const recentChats = (tree?.conversations ?? []).slice(0, 6);

  const accountMenuContent = (
    <DropdownMenuContent
      align={collapsed ? "end" : "start"}
      side={collapsed ? "right" : "top"}
      className="w-56"
    >
      <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">
        {user?.email}
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild>
        <Link href="/settings" onClick={onNavigate}>
          <Settings className="size-4" />
          <span>Settings</span>
        </Link>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">
        Theme
      </DropdownMenuLabel>
      <DropdownMenuItem onClick={() => setTheme("light")}>
        <Sun className="size-4" />
        <span>Light</span>
        {theme === "light" ? <Check className="ml-auto size-3.5" /> : null}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => setTheme("dark")}>
        <Moon className="size-4" />
        <span>Dark</span>
        {theme === "dark" ? <Check className="ml-auto size-3.5" /> : null}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => setTheme("system")}>
        <Monitor className="size-4" />
        <span>System</span>
        {theme === "system" ? <Check className="ml-auto size-3.5" /> : null}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => void logout()}>
        <LogOut className="size-4" />
        <span>Sign out</span>
      </DropdownMenuItem>
    </DropdownMenuContent>
  );

  if (collapsed) {
    return (
      <div className="flex h-full flex-col items-center justify-between py-3">
        <div className="flex flex-col items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Expand sidebar"
                onClick={() => setSidebarCollapsed(false)}
                className="flex size-8 items-center justify-center rounded-[10px] text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <PanelLeft className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Expand sidebar</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="brand"
                size="icon"
                className="size-8"
                aria-label="New question"
                onClick={() => void startChat({})}
              >
                <MessageSquarePlus className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">New question</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Upload document"
                onClick={() => setActiveDialog({ type: "upload", folderId: null })}
                className="flex size-8 items-center justify-center rounded-[10px] text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Upload className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Upload document</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Search workspace"
                onClick={() => setCommandOpen(true)}
                className="flex size-8 items-center justify-center rounded-[10px] text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Search className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Search or jump to (⌘K)</TooltipContent>
          </Tooltip>

          <div className="my-1 h-px w-5 bg-sidebar-border" />

          {navItems.map(({ href, label, Icon, active }) => (
            <Tooltip key={href}>
              <TooltipTrigger asChild>
                <Link
                  href={href}
                  aria-label={label}
                  className={cn(
                    "flex size-8 items-center justify-center rounded-[10px] transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "bg-card font-semibold text-foreground shadow-pill"
                      : "text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                </Link>
              </TooltipTrigger>
              <TooltipContent side="right">{label}</TooltipContent>
            </Tooltip>
          ))}
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Account menu"
              className="flex size-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {userInitial}
            </button>
          </DropdownMenuTrigger>
          {accountMenuContent}
        </DropdownMenu>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between px-3">
        <Link
          href="/home"
          onClick={onNavigate}
          className="flex items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <BrandMark />
          <span className="text-[17px] font-bold tracking-tight text-foreground">DocLens</span>
        </Link>
        <button
          type="button"
          aria-label="Collapse sidebar"
          onClick={() => setSidebarCollapsed(true)}
          className="hidden size-7 items-center justify-center rounded-[10px] text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:flex"
        >
          <PanelLeft className="size-4" />
        </button>
      </div>

      <div className="space-y-2 px-3 pb-3">
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            void startChat({});
          }}
          className="flex h-9 w-full items-center justify-between rounded-[10px] border border-border-strong bg-card px-3 text-[13px] font-semibold text-foreground shadow-pill transition-all duration-150 hover:border-brand/50 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex items-center gap-2 truncate">
            <MessageSquarePlus className="size-4 shrink-0 text-brand-strong" />
            <span className="truncate">New question</span>
          </span>
          <kbd className="font-mono text-[10.5px] font-medium text-muted-foreground">⌘K</kbd>
        </button>

        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            setCommandOpen(true);
          }}
          className="flex h-8 w-full items-center gap-2 rounded-[10px] px-2.5 text-[12.5px] text-muted-foreground transition-colors duration-150 hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Search className="size-3.5 shrink-0" />
          <span className="truncate">Search workspace…</span>
        </button>
      </div>

      <nav className="space-y-0.5 px-2.5">
        {navItems.map(({ href, label, Icon, active }) => (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            className={cn(
              "flex h-8 items-center gap-2 rounded-[10px] px-2.5 text-[13px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-card font-semibold text-foreground shadow-pill"
                : "text-muted-foreground hover:bg-accent/70 hover:text-foreground",
            )}
          >
            <Icon className="size-4 shrink-0" />
            <span>{label}</span>
          </Link>
        ))}
      </nav>

      <div className="mt-5 flex items-center justify-between px-4 pb-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
          Folders
        </span>
        <div className="flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="New folder"
                onClick={() => {
                  onNavigate?.();
                  setActiveDialog({ type: "new-folder", parentId: null });
                }}
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <FolderPlus className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">New folder</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Upload document"
                onClick={() => {
                  onNavigate?.();
                  setActiveDialog({ type: "upload", folderId: null });
                }}
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Upload className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">Upload document</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1 px-2">
        {loading ? (
          <div className="space-y-1.5 px-2 py-1">
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-7 w-4/5" />
            <Skeleton className="h-7 w-3/4" />
          </div>
        ) : (
          <div className="space-y-4 pb-4">
            <div className="space-y-0.5">
              {tree?.folders.map((folder) => (
                <FolderTreeItem key={folder.id} folder={folder} onNavigate={onNavigate} />
              ))}
              {tree && tree.rootDocuments.length > 0 ? (
                <div className={tree.folders.length > 0 ? "pt-1.5" : undefined}>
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
                <p className="px-2.5 py-1.5 text-xs text-muted-foreground">No documents yet</p>
              ) : null}
            </div>

            {recentChats.length > 0 ? (
              <div className="space-y-0.5">
                <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                  In workspace
                </p>
                {recentChats.map((conv) => {
                  const active = pathname === `/chat/${conv.id}`;
                  return (
                    <Link
                      key={conv.id}
                      href={`/chat/${conv.id}`}
                      onClick={onNavigate}
                      className={cn(
                        "flex h-8 items-center gap-2 rounded-[10px] px-2.5 text-[13px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active
                          ? "bg-card font-semibold text-foreground shadow-pill"
                          : "text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                      )}
                    >
                      <MessageSquare className="size-3.5 shrink-0 opacity-75" />
                      <span className="min-w-0 flex-1 truncate">
                        {conv.title ?? "Untitled question"}
                      </span>
                      {conv.hasOutdatedAnswers ? (
                        <span
                          role="img"
                          aria-label="Has outdated answers"
                          title="Has outdated answers"
                          className="size-2 shrink-0 rounded-full bg-warn"
                        />
                      ) : null}
                    </Link>
                  );
                })}
              </div>
            ) : null}
          </div>
        )}
      </ScrollArea>

      <div className="shrink-0 border-t border-sidebar-border p-2.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Account menu"
              className="flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left transition-colors duration-[120ms] hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                {userInitial}
              </span>
              <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
                <Lock className="size-3 shrink-0" />
                <span className="truncate">Only you can see your files</span>
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          {accountMenuContent}
        </DropdownMenu>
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
          "hidden h-screen shrink-0 border-r border-sidebar-border bg-sidebar transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] lg:sticky lg:top-0 lg:block",
          sidebarCollapsed ? "w-[56px]" : "w-[252px]",
        )}
      >
        <SidebarContent collapsed={sidebarCollapsed} />
      </aside>

      <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent side="left" className="w-[252px] bg-sidebar p-0">
          <SheetTitle className="sr-only">Workspace navigation</SheetTitle>
          <SidebarContent onNavigate={() => setMobileSidebarOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}
