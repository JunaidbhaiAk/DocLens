"use client";

import { useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { Skeleton } from "@/components/ui/skeleton";

interface TextPreviewProps {
  documentId: string;
  versionId: string;
  mimeType: string;
}

export function TextPreview({ documentId, versionId, mimeType }: TextPreviewProps) {
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadText = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${documentId}/versions/${versionId}/file`, {
        credentials: "include",
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const text = await res.text();
      setContent(text);
    } catch {
      setError("Failed to load file preview.");
    } finally {
      setLoading(false);
    }
  }, [documentId, versionId]);

  useEffect(() => {
    void loadText();
  }, [loadText]);

  if (loading) {
    return (
      <div className="space-y-2 p-2">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }

  if (error || content === null) {
    return <ErrorBanner message={error ?? "Unable to preview file."} onRetry={() => void loadText()} />;
  }

  if (mimeType.includes("markdown")) {
    return (
      <div className="prose-doc space-y-3 font-serif text-[15px] leading-relaxed text-foreground [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_h1]:font-sans [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:pt-2 [&_h2]:font-sans [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-sans [&_h3]:text-sm [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-[10px] [&_pre]:border [&_pre]:bg-muted/50 [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-xs [&_table]:w-full [&_table]:border-collapse [&_table]:font-sans [&_table]:text-[13px] [&_td]:border [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-muted/50 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_ul]:list-disc [&_ul]:pl-5">
        <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
          {content}
        </ReactMarkdown>
      </div>
    );
  }

  return (
    <pre className="overflow-x-auto whitespace-pre-wrap font-serif text-[15px] leading-relaxed text-foreground">
      {content}
    </pre>
  );
}
