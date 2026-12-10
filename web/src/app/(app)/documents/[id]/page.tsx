"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { StatusBadge } from "@/components/documents/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import type { ConversationDto, DocumentDetailDto } from "@/lib/types";

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), { ssr: false });

export default function DocumentDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [doc, setDoc] = useState<DocumentDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const loadDetail = useCallback(async () => {
    try {
      const data = await apiGet<DocumentDetailDto>(`/documents/${params.id}`);
      setDoc(data);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        return;
      }
      setError(err instanceof ApiError ? err.message : "Failed to load document.");
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  async function handleAskQuestion(question: string) {
    if (!doc || asking) {
      return;
    }
    setAsking(true);
    try {
      const conv = await apiPost<ConversationDto>("/conversations", {
        scopeDocumentIds: [doc.id],
      });
      router.push(`/chat/${conv.id}?q=${encodeURIComponent(question)}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to start chat.");
      setAsking(false);
    }
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading document...</p>;
  }

  if (error || !doc) {
    return (
      <Card>
        <CardContent className="flex items-center justify-between py-6">
          <p role="alert" className="text-sm text-destructive">
            {error ?? "Document not found."}
          </p>
          <Button asChild variant="outline" size="sm">
            <Link href="/documents">Back to documents</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  const currentVersion =
    doc.versions.find((v) => v.id === doc.currentVersionId) ?? doc.versions[0] ?? null;
  const overview = currentVersion?.overview ?? null;
  const isPdf = currentVersion?.mimeType === "application/pdf";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/documents" className="text-xs text-muted-foreground hover:underline">
            ← Back to documents
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{doc.title}</h1>
        </div>
        <Button
          type="button"
          disabled={asking}
          onClick={() => void handleAskQuestion("Summarize the key points in this document.")}
        >
          Chat with this document
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Overview</CardTitle>
          <CardDescription>
            Auto-generated summary, topics, and suggested questions for the current version.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!overview ? (
            <p className="text-sm text-muted-foreground">
              No overview available for this version yet.
            </p>
          ) : (
            <>
              <p className="text-sm leading-relaxed">{overview.summary}</p>
              <div className="flex flex-wrap gap-1.5">
                {overview.keyTopics.map((topic) => (
                  <Badge key={topic} variant="secondary">
                    {topic}
                  </Badge>
                ))}
              </div>
              <div className="space-y-2 pt-2">
                <p className="text-xs font-medium uppercase text-muted-foreground">
                  Suggested questions
                </p>
                <div className="space-y-2">
                  {overview.suggestedQuestions.map((question) => (
                    <div
                      key={question}
                      className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm"
                    >
                      <span>{question}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={asking}
                        onClick={() => void handleAskQuestion(question)}
                      >
                        Ask
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Versions</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="divide-y">
            {doc.versions.map((ver) => (
              <div key={ver.id} className="flex items-center justify-between py-2.5 text-sm">
                <div className="flex items-center gap-3">
                  <span className="font-medium">v{ver.versionNumber}</span>
                  <StatusBadge version={ver} />
                  {ver.id === doc.currentVersionId ? (
                    <Badge variant="outline">Current</Badge>
                  ) : null}
                </div>
                <span className="text-xs text-muted-foreground">
                  {new Date(ver.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {currentVersion && isPdf ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Document Preview (v{currentVersion.versionNumber})</CardTitle>
          </CardHeader>
          <CardContent>
            <PdfViewer documentId={doc.id} versionId={currentVersion.id} initialPage={1} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
