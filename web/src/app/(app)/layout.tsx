"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AppHeader } from "@/components/workspace/AppHeader";
import { CommandPalette } from "@/components/workspace/CommandPalette";
import { Sidebar } from "@/components/workspace/Sidebar";
import { WorkspaceDialogs } from "@/components/workspace/WorkspaceDialogs";
import { WorkspaceProvider, useWorkspace } from "@/components/workspace/WorkspaceProvider";

function AppShell({ children }: { children: ReactNode }) {
  const { user, loading, error } = useWorkspace();

  if (loading) {
    return (
      <div className="flex min-h-screen bg-background">
        <div className="hidden w-[252px] shrink-0 space-y-3 border-r border-sidebar-border bg-sidebar p-4 lg:block">
          <Skeleton className="h-7 w-28" />
          <Skeleton className="h-9 w-full rounded-[10px]" />
          <Skeleton className="h-8 w-full rounded-[10px]" />
          <div className="space-y-1.5 pt-3">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-5/6" />
            <Skeleton className="h-8 w-4/5" />
          </div>
          <div className="space-y-1.5 pt-4">
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-7 w-3/4" />
          </div>
        </div>
        <div className="flex flex-1 flex-col">
          <div className="flex h-14 items-center border-b border-border px-6">
            <Skeleton className="h-4 w-44" />
          </div>
          <div className="mx-auto w-full max-w-4xl space-y-5 p-6 lg:p-8">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-4 w-72" />
            <div className="space-y-2 pt-2">
              <Skeleton className="h-12 w-full rounded-[14px]" />
              <Skeleton className="h-12 w-full rounded-[14px]" />
              <Skeleton className="h-12 w-full rounded-[14px]" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error && !user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 px-4 text-center">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          Retry
        </Button>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader />
        <main className="studio-view flex-1 px-4 py-6 lg:px-8">{children}</main>
      </div>
      <CommandPalette />
      <WorkspaceDialogs />
    </div>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <WorkspaceProvider>
      <AppShell>{children}</AppShell>
    </WorkspaceProvider>
  );
}
