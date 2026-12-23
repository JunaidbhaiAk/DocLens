"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ChangeSummaryView } from "@/components/documents/ChangeSummaryView";
import { Button } from "@/components/ui/button";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Skeleton } from "@/components/ui/skeleton";
import { type BreadcrumbItem, usePageHeader } from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import { formatDisplayName } from "@/lib/format";
import type { JobDto, VersionChangesResponseDto } from "@/lib/types";

export default function VersionChangesPage() {
  const params = useParams<{ id: string; versionId: string }>();
  const [data, setData] = useState<VersionChangesResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadChanges = useCallback(async () => {
    try {
      const res = await apiGet<VersionChangesResponseDto>(
        `/documents/${params.id}/versions/${params.versionId}/changes`,
      );
      setData(res);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setError(err instanceof ApiError ? err.message : "Failed to load change summary.");
    } finally {
      setLoading(false);
    }
  }, [params.id, params.versionId]);

  useEffect(() => {
    void loadChanges();
  }, [loadChanges]);

  const isPending = data?.summary.status === "PENDING";
  const retryJobActive = Boolean(
    data?.retryJob &&
      (data.retryJob.status === "QUEUED" || data.retryJob.status === "RUNNING"),
  );
  const shouldPoll = isPending || retryJobActive;

  useEffect(() => {
    if (!shouldPoll) return;
    const timer = window.setInterval(() => {
      void loadChanges();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [shouldPoll, loadChanges]);

  async function handleRetry() {
    if (retrying || retryJobActive) return;
    setRetrying(true);
    try {
      const job = await apiPost<JobDto>(
        `/documents/${params.id}/versions/${params.versionId}/changes/retry`,
        {},
      );
      setData((prev) => (prev ? { ...prev, retryJob: job } : prev));
      await loadChanges();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Summary retry failed.");
    } finally {
      setRetrying(false);
    }
  }

  const breadcrumbs = useMemo<BreadcrumbItem[]>(() => {
    const docLabel = data ? formatDisplayName(data.summary.documentTitle) : "Document";
    const verLabel = data ? `v${data.summary.toVersionNumber} changes` : "Changes";
    return [
      { label: "Home", href: "/home" },
      { label: "Documents", href: "/documents" },
      { label: docLabel, href: `/documents/${params.id}` },
      { label: verLabel },
    ];
  }, [data, params.id]);

  const headerActions = useMemo(
    () => (
      <Button asChild variant="outline" size="sm">
        <Link href={`/documents/${params.id}`}>Back to document</Link>
      </Button>
    ),
    [params.id],
  );

  usePageHeader(breadcrumbs, headerActions);

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-32 w-full rounded-[14px]" />
        <Skeleton className="h-32 w-full rounded-[14px]" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <ErrorBanner message={error ?? "Change summary not found."} onRetry={() => void loadChanges()} />
        <Button asChild variant="outline" size="sm">
          <Link href={`/documents/${params.id}`}>Back to document</Link>
        </Button>
      </div>
    );
  }

  return (
    <ChangeSummaryView
      data={data}
      retrying={retrying || retryJobActive}
      onRetry={() => void handleRetry()}
    />
  );
}
