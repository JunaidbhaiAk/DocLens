import { env } from "../env.js";
import type { ClaimedJob } from "../jobs/jobLease.js";
import { type JobOutcome, NOTHING_TO_WRITE } from "../jobs/jobRunner.js";
import { embedDocuments, type DocumentEmbeddings } from "../lib/embeddings.js";
import { logger } from "../lib/logger.js";
import { normalizeText } from "../lib/normalizeText.js";
import { prisma } from "../lib/prisma.js";
import { isTerminalQuotaError, MAX_BACKGROUND_ATTEMPTS } from "../lib/retryPolicy.js";
import { MissingFileError, readStoredFile } from "../lib/storage.js";
import { type ChunkOutput, chunkDocument } from "./chunker.js";
import { prepareVersionDiff } from "./changeSummary.js";
import { parseDocx } from "./parseDocx.js";
import { type ParsePdfOptions, parsePdf } from "./parsePdf.js";
import { loadParsedText, saveParsedText } from "./parsedText.js";
import { parseText } from "./parseText.js";
import { replaceChunks } from "./saveChunks.js";
import {
  IngestionError,
  type ParsedDocument,
  type VisionRead,
  VisionRetryError,
} from "./types.js";
import { commitToVersion, goLive } from "./versionWrites.js";

async function loadVersion(job: ClaimedJob) {
  return prisma.documentVersion.findFirst({
    where: { id: job.targetId, userId: job.userId },
    select: {
      id: true,
      documentId: true,
      userId: true,
      versionNumber: true,
      status: true,
      storageKey: true,
      mimeType: true,
      document: { select: { title: true, currentVersionId: true } },
    },
  });
}

type Version = NonNullable<Awaited<ReturnType<typeof loadVersion>>>;

/** A storage outage passes through as a 503; a file that is gone fails at once. */
async function readVersionFile(storageKey: string): Promise<Buffer> {
  try {
    return await readStoredFile(storageKey);
  } catch (err) {
    if (err instanceof MissingFileError) {
      throw new IngestionError(
        "PARSE_FAILED",
        "The uploaded file could not be found. Please upload it again.",
        { cause: err },
      );
    }
    throw err;
  }
}

async function parseByMimeType(
  file: Buffer,
  mimeType: string,
  options: ParsePdfOptions,
): Promise<ParsedDocument> {
  if (mimeType === "application/pdf") {
    return parsePdf(file, options);
  }
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    return parseDocx(file);
  }
  return parseText(file);
}

/** Reads the file. If vision asks for another attempt, the pages it did read are kept for it. */
async function readText(
  job: ClaimedJob,
  signal: AbortSignal,
  version: Version,
  alreadyRead: VisionRead | undefined,
): Promise<ParsedDocument> {
  const owner = { userId: job.userId, versionId: version.id };
  try {
    const raw = await parseByMimeType(await readVersionFile(version.storageKey), version.mimeType, {
      finalAttempt: job.attempts >= MAX_BACKGROUND_ATTEMPTS,
      alreadyRead,
    });
    // One normalized text for chunks, overview, watch-outs and diffs, so they all agree (F14).
    return {
      ...raw,
      pages: raw.pages.map((page) => ({ ...page, markdown: normalizeText(page.markdown) })),
    };
  } catch (err) {
    if (err instanceof VisionRetryError && err.read.pages.length > 0) {
      await commitToVersion(job, signal, (tx) =>
        saveParsedText(tx, owner, { complete: false, document: partialDocument(err.read) }),
      );
    }
    throw err;
  }
}

function partialDocument({ pages, providers }: VisionRead): ParsedDocument {
  const visionPages = pages.flatMap((p) => (p.page === null ? [] : [p.page]));
  return {
    pageCount: null,
    pages,
    parseStats: {
      totalPages: null,
      visionPages,
      fallbackPages: [],
      imagePages: [],
      visionProviders: providers,
    },
  };
}

function chunkParsed(title: string, parsed: ParsedDocument): ChunkOutput[] {
  const hasText = parsed.pages.some((page) => page.markdown.trim().length > 0);
  const chunks = hasText ? chunkDocument({ title, pages: parsed.pages }) : [];
  if (chunks.length === 0) {
    throw new IngestionError("NO_TEXT", "We couldn't read any text from this file.");
  }
  if (chunks.length > env.MAX_CHUNKS_PER_DOC) {
    throw new IngestionError(
      "CONTEXT_LIMIT_EXCEEDED",
      `This document produces ${chunks.length} chunks, exceeding the ${env.MAX_CHUNKS_PER_DOC}-chunk limit.`,
    );
  }
  return chunks;
}

/** A retry after the text was saved reads neither the file nor the scanned pages again. */
async function readAndChunk(job: ClaimedJob, signal: AbortSignal, version: Version) {
  const saved = await loadParsedText(job.userId, version.id);
  if (saved?.complete) {
    return { parsed: saved.document, chunks: chunkParsed(version.document.title, saved.document) };
  }
  const alreadyRead = saved
    ? {
        pages: saved.document.pages,
        providers: saved.document.parseStats.visionProviders ?? { gemini: 0, openai: 0 },
      }
    : undefined;
  const parsed = await readText(job, signal, version, alreadyRead);
  const chunks = chunkParsed(version.document.title, parsed);
  await commitToVersion(job, signal, (tx) =>
    saveParsedText(
      tx,
      { userId: job.userId, versionId: version.id },
      { complete: true, document: parsed },
    ),
  );
  return { parsed, chunks };
}

async function embedChunks(chunks: ChunkOutput[]): Promise<DocumentEmbeddings> {
  try {
    return await embedDocuments(chunks.map((c) => c.embedText));
  } catch (err) {
    if (isTerminalQuotaError(err)) {
      throw new IngestionError(
        "AI_QUOTA_EXCEEDED",
        "AI service daily limit reached. Please try again later.",
        { cause: err },
      );
    }
    throw new IngestionError("EMBEDDING_FAILED", "Embedding service failed. Please try again.", {
      cause: err,
    });
  }
}

async function ingest(job: ClaimedJob, signal: AbortSignal, version: Version): Promise<JobOutcome> {
  const startedAt = Date.now();
  const setStage = (stage: string) =>
    commitToVersion(job, signal, (tx) =>
      tx.documentVersion.update({
        where: { id: version.id },
        data: { status: "PROCESSING", stage, runAfter: null, errorCode: null, errorMessage: null },
      }),
    );

  await setStage("parsing");
  const { parsed, chunks } = await readAndChunk(job, signal, version);
  const parsedAt = Date.now();
  await setStage("embedding");
  const vectors = await embedChunks(chunks);
  const embeddedAt = Date.now();
  await commitToVersion(job, signal, (tx) => replaceChunks(tx, version, chunks, vectors));
  // Against the old chunks, which the swap deletes, so it has to run before it.
  const diff = await prepareVersionDiff({
    fromVersionId: version.document.currentVersionId,
    toVersionId: version.id,
    documentId: version.documentId,
    userId: version.userId,
    newChunks: chunks,
  });

  const results = { parsed, vectors, diff };
  return {
    write: (tx) => goLive(tx, job, version.documentId, results),
    committed: () =>
      logger.info(
        {
          versionId: version.id,
          documentId: version.documentId,
          pageCount: parsed.pageCount,
          chunkCount: chunks.length,
          unreadPageCount: parsed.parseStats.unreadPages?.length ?? 0,
          skippedVisionPageCount: parsed.parseStats.skippedVisionPages?.length ?? 0,
          parsingMs: parsedAt - startedAt,
          visionMs: parsed.parseStats.visionDurationMs ?? 0,
          embeddingMs: embeddedAt - parsedAt,
          durationMs: Date.now() - startedAt,
        },
        "Document version ready",
      ),
  };
}

/** PROCESS_VERSION: read, chunk, embed, then make the version current. */
export async function processVersionJob(job: ClaimedJob, signal: AbortSignal): Promise<JobOutcome> {
  const version = await loadVersion(job);
  if (!version || version.status === "READY" || version.status === "SUPERSEDED") {
    return NOTHING_TO_WRITE;
  }
  try {
    return await ingest(job, signal, version);
  } catch (err) {
    // Whatever a deletion broke on the way, it is not a failure: there is nothing left to do.
    if (await loadVersion(job)) throw err;
    logger.info({ versionId: job.targetId }, "Ingestion aborted because resource was deleted");
    return NOTHING_TO_WRITE;
  }
}
