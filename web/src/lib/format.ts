export function formatDisplayName(rawTitle: string): string {
  const withoutExt = rawTitle.replace(/\.(pdf|docx|md|txt)$/i, "");
  return withoutExt.replace(/_/g, " ").replace(/\s+/g, " ").trim() || rawTitle;
}

/** [1, 3, 4] -> "Pages 1, 3–4"; [3] -> "Page 3". */
export function formatPageList(pages: number[]): string {
  const sorted = Array.from(new Set(pages)).sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (sorted[j + 1] === (sorted[j] ?? 0) + 1) j++;
    parts.push(j > i ? `${sorted[i]}–${sorted[j]}` : String(sorted[i]));
    i = j + 1;
  }
  return `${sorted.length === 1 ? "Page" : "Pages"} ${parts.join(", ")}`;
}

/** Notices about pages that were not read, or an empty list when everything was (TECH-06 F7). */
export function pageReadNotices(version: {
  skippedVisionPages?: number[];
  unreadPages?: number[];
  visionPageLimit?: number;
}): string[] {
  const notices: string[] = [];
  const skipped = version.skippedVisionPages ?? [];
  const unread = version.unreadPages ?? [];
  if (skipped.length > 0) {
    const limit = version.visionPageLimit ? ` (limit of ${version.visionPageLimit} per document)` : "";
    notices.push(`${formatPageList(skipped)} look scanned or image-heavy and weren't read${limit}.`);
  }
  if (unread.length > 0) {
    notices.push(`${formatPageList(unread)} couldn't be read right now (AI service unavailable).`);
  }
  return notices;
}

export function formatFileExtension(mimeType?: string | null): string {
  if (!mimeType) return "TXT";
  if (mimeType.includes("pdf")) return "PDF";
  if (mimeType.includes("wordprocessingml") || mimeType.includes("docx")) return "DOCX";
  if (mimeType.includes("markdown")) return "MD";
  return "TXT";
}

export function formatRelativeDate(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
