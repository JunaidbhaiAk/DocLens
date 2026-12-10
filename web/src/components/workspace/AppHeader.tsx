"use client";

import { ChevronRight, Menu, Search } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "./WorkspaceProvider";

export function AppHeader() {
  const {
    headerBreadcrumbs,
    headerActions,
    setMobileSidebarOpen,
    setCommandOpen,
  } = useWorkspace();

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b bg-background/85 px-4 backdrop-blur-sm lg:px-6">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Open menu"
          onClick={() => setMobileSidebarOpen(true)}
          className="shrink-0 lg:hidden"
        >
          <Menu className="size-4" />
        </Button>

        <nav aria-label="Breadcrumbs" className="flex min-w-0 items-center gap-1.5 text-sm">
          {headerBreadcrumbs.map((crumb, idx) => {
            const isLast = idx === headerBreadcrumbs.length - 1;
            return (
              <Fragment key={`${crumb.label}-${idx}`}>
                {idx > 0 ? (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                ) : null}
                {crumb.href && !isLast ? (
                  <Link
                    href={crumb.href}
                    className="truncate text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {crumb.label}
                  </Link>
                ) : (
                  <span
                    className={
                      isLast
                        ? "truncate font-medium text-foreground"
                        : "truncate text-muted-foreground"
                    }
                  >
                    {crumb.label}
                  </span>
                )}
              </Fragment>
            );
          })}
        </nav>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {headerActions}
        <Button
          variant="outline"
          size="sm"
          onClick={() => setCommandOpen(true)}
          className="hidden h-8 gap-2 px-2.5 text-xs text-muted-foreground sm:inline-flex"
        >
          <Search className="size-3.5" />
          <span>Search</span>
          <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
        </Button>
      </div>
    </header>
  );
}
