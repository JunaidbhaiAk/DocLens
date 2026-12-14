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
        <div className="hidden w-[264px] shrink-0 space-y-3 border-r border-sidebar-border bg-sidebar p-4 lg:block">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
        <div className="flex-1 space-y-6 p-6">
          <Skeleton className="h-8 w-48" />
          <div className="space-y-2">
            <Skeleton className="h-11 w-full rounded-lg" />
            <Skeleton className="h-11 w-full rounded-lg" />
            <Skeleton className="h-11 w-full rounded-lg" />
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
        <main className="flex-1 px-4 py-6 lg:px-8">{children}</main>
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
