"use client";

import { ChevronRight, Menu } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "./WorkspaceProvider";

export function AppHeader() {
  const { headerBreadcrumbs, headerActions, setMobileSidebarOpen } = useWorkspace();

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border bg-background/95 px-4 transition-colors duration-150 backdrop-blur-sm lg:px-6">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Open navigation"
          onClick={() => setMobileSidebarOpen(true)}
          className="size-8 shrink-0 lg:hidden"
        >
          <Menu className="size-4" />
        </Button>

        <nav aria-label="Breadcrumbs" className="flex min-w-0 items-center gap-1.5 text-[13px]">
          {headerBreadcrumbs.map((crumb, idx) => {
            const isLast = idx === headerBreadcrumbs.length - 1;
            return (
              <Fragment key={`${crumb.label}-${idx}`}>
                {idx > 0 ? (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
                ) : null}
                {crumb.href && !isLast ? (
                  <Link
                    href={crumb.href}
                    className="truncate text-muted-foreground transition-colors duration-[120ms] hover:text-foreground"
                  >
                    {crumb.label}
                  </Link>
                ) : (
                  <span
                    className={
                      isLast
                        ? "truncate font-semibold text-foreground"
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

      {headerActions ? <div className="flex shrink-0 items-center gap-2">{headerActions}</div> : null}
    </header>
  );
}
