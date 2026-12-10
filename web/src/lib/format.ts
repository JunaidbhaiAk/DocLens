export function formatDisplayName(rawTitle: string): string {
  const withoutExt = rawTitle.replace(/\.(pdf|docx|md|txt)$/i, "");
  return withoutExt.replace(/_/g, " ").replace(/\s+/g, " ").trim() || rawTitle;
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
