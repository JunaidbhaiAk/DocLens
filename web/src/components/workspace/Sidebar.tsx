"use client";

import {
  Check,
  ChevronDown,
  FileText,
  FolderPlus,
  Home,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
  Moon,
  PanelLeft,
  Plus,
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

function BrandGlyph() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="size-4 shrink-0 text-foreground"
    >
      <rect x="2.5" y="2.5" width="15" height="15" rx="3" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="10" cy="10" r="3" stroke="currentColor" strokeWidth="1.6" />
    </svg>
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
      href: "/chat",
      label: "Chats",
      Icon: MessageSquare,
      active: pathname.startsWith("/chat"),
    },
  ];

  const userInitial = (user?.email[0] ?? "U").toUpperCase();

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
                className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-[120ms] hover:bg-zinc-100 hover:text-foreground dark:hover:bg-zinc-800/60"
              >
                <PanelLeft className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Expand sidebar</TooltipContent>
          </Tooltip>

          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" className="size-8" aria-label="New">
                    <Plus className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="right">New</TooltipContent>
            </Tooltip>
            <DropdownMenuContent side="right" align="start" className="w-44">
              <DropdownMenuItem onClick={() => setActiveDialog({ type: "upload", folderId: null })}>
                <Upload className="size-4" />
                Upload
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setActiveDialog({ type: "new-folder", parentId: null })}>
                <FolderPlus className="size-4" />
                New folder
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void startChat({})}>
                <MessageSquarePlus className="size-4" />
                New chat
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Search workspace"
                onClick={() => setCommandOpen(true)}
                className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-[120ms] hover:bg-zinc-100 hover:text-foreground dark:hover:bg-zinc-800/60"
              >
                <Search className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Search (⌘K)</TooltipContent>
          </Tooltip>

          <div className="my-1 h-px w-5 bg-sidebar-border" />

          {navItems.map(({ href, label, Icon, active }) => (
            <Tooltip key={href}>
              <TooltipTrigger asChild>
                <Link
                  href={href}
                  aria-label={label}
                  className={cn(
                    "flex size-8 items-center justify-center rounded-md transition-colors duration-[120ms]",
                    active
                      ? "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400"
                      : "text-muted-foreground hover:bg-zinc-100 hover:text-foreground dark:hover:bg-zinc-800/60",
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
              className="flex size-8 items-center justify-center rounded-full bg-zinc-200 text-xs font-medium text-foreground dark:bg-zinc-800"
            >
              {userInitial}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="end" className="w-52">
            <DropdownMenuLabel className="truncate font-normal text-xs text-muted-foreground">
              {user?.email}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link href="/settings">
                <Settings className="size-4" />
                Settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
              Theme
            </DropdownMenuLabel>
            <DropdownMenuItem onClick={() => setTheme("light")}>
              <Sun className="size-4" />
              Light
              {theme === "light" ? <Check className="ml-auto size-3.5" /> : null}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setTheme("dark")}>
              <Moon className="size-4" />
              Dark
              {theme === "dark" ? <Check className="ml-auto size-3.5" /> : null}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setTheme("system")}>
              <Monitor className="size-4" />
              System
              {theme === "system" ? <Check className="ml-auto size-3.5" /> : null}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void logout()}>
              <LogOut className="size-4" />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center justify-between px-3">
        <Link href="/home" onClick={onNavigate} className="flex items-center gap-2">
          <BrandGlyph />
          <span className="text-[14px] font-semibold tracking-tight text-foreground">DocLens</span>
        </Link>
        <button
          type="button"
          aria-label="Collapse sidebar"
          onClick={() => setSidebarCollapsed(true)}
          className="hidden size-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-[120ms] hover:bg-zinc-100 hover:text-foreground dark:hover:bg-zinc-800/60 lg:flex"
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
          className="flex h-8 w-full items-center justify-between rounded-md border border-border bg-background px-2.5 text-[13px] text-muted-foreground transition-colors duration-[120ms] hover:border-zinc-300 hover:text-foreground dark:hover:border-zinc-700"
        >
          <span className="flex items-center gap-2">
            <Search className="size-3.5" />
            <span>Search</span>
          </span>
          <kbd className="font-mono text-[11px] text-muted-foreground">⌘K</kbd>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" className="h-8 w-full justify-between px-3 text-[13px]">
              <span className="flex items-center gap-1.5">
                <Plus className="size-3.5" />
                <span>New</span>
              </span>
              <ChevronDown className="size-3.5 opacity-70" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[236px]">
            <DropdownMenuItem
              onClick={() => {
                onNavigate?.();
                setActiveDialog({ type: "upload", folderId: null });
              }}
            >
              <Upload className="size-4" />
              <span>Upload</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                onNavigate?.();
                setActiveDialog({ type: "new-folder", parentId: null });
              }}
            >
              <FolderPlus className="size-4" />
              <span>New folder</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                onNavigate?.();
                void startChat({});
              }}
            >
              <MessageSquarePlus className="size-4" />
              <span>New chat</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <nav className="space-y-0.5 px-2">
        {navItems.map(({ href, label, Icon, active }) => (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            className={cn(
              "flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] transition-colors duration-[120ms]",
              active
                ? "bg-indigo-50 font-medium text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400"
                : "text-muted-foreground hover:bg-zinc-100 hover:text-foreground dark:hover:bg-zinc-800/60",
            )}
          >
            <Icon className="size-4 shrink-0" />
            <span>{label}</span>
          </Link>
        ))}
      </nav>

      <div className="mt-4 flex items-center justify-between px-4 pb-1">
        <span className="text-xs font-medium text-muted-foreground">Folders</span>
      </div>

      <ScrollArea className="min-h-0 flex-1 px-2">
        {loading ? (
          <div className="space-y-1.5 px-2 py-1">
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-7 w-4/5" />
            <Skeleton className="h-7 w-3/4" />
          </div>
        ) : (
          <div className="space-y-0.5 pb-4">
            {tree?.folders.map((folder) => (
              <FolderTreeItem key={folder.id} folder={folder} onNavigate={onNavigate} />
            ))}
            {tree && tree.rootDocuments.length > 0 ? (
              <div className="pt-2">
                {tree.folders.length > 0 ? (
                  <p className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">Unfiled</p>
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
              <p className="px-2.5 py-2 text-xs text-muted-foreground">Empty</p>
            ) : null}
          </div>
        )}
      </ScrollArea>

      <div className="shrink-0 border-t border-sidebar-border p-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left transition-colors duration-[120ms] hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-zinc-800/60"
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs font-medium text-foreground dark:bg-zinc-800">
                {userInitial}
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">
                {user?.email}
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="w-56">
            <DropdownMenuItem asChild>
              <Link href="/settings" onClick={onNavigate}>
                <Settings className="size-4" />
                <span>Settings</span>
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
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
          "hidden h-screen shrink-0 border-r border-sidebar-border bg-sidebar transition-[width] duration-[120ms] lg:sticky lg:top-0 lg:block",
          sidebarCollapsed ? "w-[52px]" : "w-[256px]",
        )}
      >
        <SidebarContent collapsed={sidebarCollapsed} />
      </aside>

      <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent side="left" className="w-[264px] bg-sidebar p-0">
          <SheetTitle className="sr-only">Workspace navigation</SheetTitle>
          <SidebarContent onNavigate={() => setMobileSidebarOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}
