import { extractWatchOuts } from "../lib/llm.js";
import { logger } from "../lib/logger.js";
import type { ChunkOutput } from "./chunker.js";
import type { ParsedPage } from "./types.js";
import {
  annotateWatchOutsWithPrevious,
  buildWatchOutInputFromChunks,
  buildWatchOutInputFromPages,
  type DocumentWatchOutsData,
  verifyAndRankWatchOuts,
} from "./watchOuts.js";

export async function generateDocumentWatchOuts(params: {
  documentId: string;
  versionId: string;
  versionNumber: number;
  title: string;
  pages?: ParsedPage[];
  chunks?: Array<Pick<ChunkOutput, "content" | "pageStart" | "sectionPath">>;
  previousWatchOuts: DocumentWatchOutsData | null;
  throwOnFailure?: boolean;
}): Promise<DocumentWatchOutsData> {
  const usePages =
    params.pages &&
    params.pages.length > 0 &&
    params.pages.some((p) => p.page !== null);

  const prepared = usePages
    ? buildWatchOutInputFromPages(params.pages!)
    : buildWatchOutInputFromChunks(
        params.chunks ??
          (params.pages ?? []).map((p) => ({
            content: p.markdown,
            pageStart: p.page,
            sectionPath: null,
          })),
      );

  if (!prepared.body.trim()) {
    return {
      status: "READY",
      items: [],
      totalFound: 0,
      cappedAtPages: prepared.cappedAtPages,
      versionNumber: params.versionNumber,
      generatedAt: new Date().toISOString(),
    };
  }

  try {
    const rawCandidates = await extractWatchOuts({
      title: params.title,
      body: prepared.body,
    });
    const verified = verifyAndRankWatchOuts(rawCandidates, prepared.units);
    const items = annotateWatchOutsWithPrevious(verified, params.previousWatchOuts);

    return {
      status: "READY",
      items,
      totalFound: items.length,
      cappedAtPages: prepared.cappedAtPages,
      versionNumber: params.versionNumber,
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (params.throwOnFailure) {
      throw err;
    }
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn(
      { documentId: params.documentId, versionId: params.versionId, errName },
      "Watch-out extraction failed; saving unavailable status",
    );
    return {
      status: "UNAVAILABLE",
      items: [],
      totalFound: 0,
      cappedAtPages: prepared.cappedAtPages,
      versionNumber: params.versionNumber,
      generatedAt: new Date().toISOString(),
    };
  }
}
