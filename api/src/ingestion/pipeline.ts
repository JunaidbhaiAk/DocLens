import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { env } from "../env.js";
import { enqueueJob } from "../jobs/jobStore.js";
import { embedDocuments, type DocumentEmbeddings } from "../lib/embeddings.js";
import { logger } from "../lib/logger.js";
import { normalizeText } from "../lib/normalizeText.js";
import { prisma } from "../lib/prisma.js";
import { isProviderConfigured } from "../lib/providerHealth.js";
import {
  computeBackoffDelayMs,
  isRetryableAsyncError,
  isTerminalQuotaError,
  MAX_BACKGROUND_ATTEMPTS,
} from "../lib/retryPolicy.js";
import { MissingFileError, readStoredFile } from "../lib/storage.js";
import { chunkDocument, type ChunkOutput } from "./chunker.js";
import { buildAndSaveVersionChangeSummary, prepareVersionDiff } from "./changeSummary.js";
import { generateDocumentOverview } from "./overview.js";
import { parseDocx } from "./parseDocx.js";
import { parsePdf } from "./parsePdf.js";
import { parseText } from "./parseText.js";
import { IngestionError, type ParsedDocument } from "./types.js";
import { parseStoredWatchOuts } from "./watchOuts.js";
import { generateDocumentWatchOuts } from "./watchOutsGenerate.js";

const CHUNK_INSERT_BATCH = 100;
// VISION_UNAVAILABLE: scanned pages failed on both providers; the parser raises it before the
// last attempt (a later one often succeeds) and on the last one only when nothing else was read.
const RETRYABLE_INGESTION_CODES = new Set(["EMBEDDING_FAILED", "AI_UNAVAILABLE", "VISION_UNAVAILABLE"]);

class AbortedDeletionError extends Error {
  constructor() {
    super("Document or version was deleted during processing");
    this.name = "AbortedDeletionError";
  }
}

async function ensureVersionAlive(versionId: string) {
  const version = await prisma.documentVersion.findUnique({
    where: { id: versionId },
    select: {
      id: true,
      documentId: true,
      userId: true,
      versionNumber: true,
      status: true,
      attempts: true,
      storageKey: true,
      mimeType: true,
      document: {
        select: { id: true, title: true, currentVersionId: true },
      },
    },
  });

  if (!version) {
    throw new AbortedDeletionError();
  }
  return version;
}

/** A storage outage passes through as a retryable 503; a file that is gone fails at once. */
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
  finalAttempt: boolean,
): Promise<ParsedDocument> {
  if (mimeType === "application/pdf") {
    return parsePdf(file, { finalAttempt });
  }
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    return parseDocx(file);
  }
  return parseText(file);
}

function isForeignKeyViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003") {
    return true;
  }
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return code === "23503";
  }
  return false;
}

async function insertChunksWithEmbeddings(
  version: { id: string; documentId: string; userId: string },
  chunks: ChunkOutput[],
  vectors: DocumentEmbeddings,
): Promise<void> {
  if (!chunks.some((_, i) => vectors.primary?.[i] || vectors.alt?.[i])) {
    throw new IngestionError("EMBEDDING_FAILED", "Embedding generation failed.");
  }
  try {
    await prisma.$transaction(async (tx) => {
      await tx.chunk.deleteMany({ where: { versionId: version.id } });

      for (let i = 0; i < chunks.length; i += CHUNK_INSERT_BATCH) {
        const chunkBatch = chunks.slice(i, i + CHUNK_INSERT_BATCH);
        const rowsSql = chunkBatch.map((chunk, offset) => {
          const vec = vectors.primary?.[i + offset];
          const altVec = vectors.alt?.[i + offset];
          // A side that failed (or whose provider is down) stays NULL; the backfill job fills it later.
          // A chunk one provider refused (422) may have no vector at all: keyword search still finds it.
          const vecSql = vec ? Prisma.sql`${`[${vec.join(",")}]`}::vector` : Prisma.sql`NULL`;
          const altSql = altVec
            ? Prisma.sql`${`[${altVec.join(",")}]`}::vector`
            : Prisma.sql`NULL`;
          return Prisma.sql`(
            ${randomUUID()}::uuid,
            ${version.documentId}::uuid,
            ${version.id}::uuid,
            ${version.userId}::uuid,
            ${chunk.chunkIndex},
            ${chunk.kind}::"ChunkKind",
            ${chunk.content},
            ${chunk.embedText},
            ${chunk.sectionPath},
            ${chunk.pageStart},
            ${chunk.pageEnd},
            ${chunk.tokenCount},
            ${vecSql},
            ${altSql}
          )`;
        });

        await tx.$executeRaw(
          Prisma.sql`INSERT INTO "Chunk" ("id", "documentId", "versionId", "userId", "chunkIndex", "kind", "content", "embedText", "sectionPath", "pageStart", "pageEnd", "tokenCount", "embedding", "embeddingAlt") VALUES ${Prisma.join(rowsSql)}`,
        );
      }
    });
  } catch (err) {
    if (isForeignKeyViolation(err)) {
      throw new AbortedDeletionError();
    }
    throw err;
  }
}

export async function runIngestionPipeline(versionId: string): Promise<void> {
  const startedAt = Date.now();
  let documentId: string | undefined;
  let attempts = 0;

  try {
    const version = await ensureVersionAlive(versionId);
    documentId = version.documentId;
    attempts = version.attempts;

    if (version.status === "QUEUED") {
      await prisma.documentVersion.updateMany({
        where: { id: versionId, status: "QUEUED" },
        data: { status: "PROCESSING", attempts: { increment: 1 }, runAfter: null, stage: "parsing" },
      });
      attempts += 1;
    } else {
      await prisma.documentVersion.updateMany({
        where: { id: versionId },
        data: { stage: "parsing", runAfter: null },
      });
    }

    const parseStart = Date.now();
    const rawParsed = await parseByMimeType(
      await readVersionFile(version.storageKey),
      version.mimeType,
      attempts >= MAX_BACKGROUND_ATTEMPTS,
    );
    // One normalized text for chunks, overview, watch-outs and diffs, so they all agree (F14).
    const parsed: ParsedDocument = {
      ...rawParsed,
      pages: rawParsed.pages.map((page) => ({ ...page, markdown: normalizeText(page.markdown) })),
    };
    const parsingMs = Date.now() - parseStart;
    const visionMs = parsed.parseStats.visionDurationMs ?? 0;
    const hasAnyText = parsed.pages.some((page) => page.markdown.trim().length > 0);
    if (!hasAnyText) {
      throw new IngestionError("NO_TEXT", "We couldn't read any text from this file.");
    }

    await ensureVersionAlive(versionId);
    const chunks = chunkDocument({
      title: version.document.title,
      pages: parsed.pages,
    });
    if (chunks.length === 0) {
      throw new IngestionError("NO_TEXT", "We couldn't read any text from this file.");
    }
    if (chunks.length > env.MAX_CHUNKS_PER_DOC) {
      throw new IngestionError(
        "CONTEXT_LIMIT_EXCEEDED",
        `This document produces ${chunks.length} chunks, exceeding the ${env.MAX_CHUNKS_PER_DOC}-chunk limit.`,
      );
    }

    await prisma.documentVersion.updateMany({
      where: { id: versionId },
      data: { stage: "embedding" },
    });

    let vectors: DocumentEmbeddings;
    const embedStart = Date.now();
    try {
      vectors = await embedDocuments(chunks.map((c) => c.embedText));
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
    const embeddingMs = Date.now() - embedStart;

    await ensureVersionAlive(versionId);
    const insertStart = Date.now();
    await insertChunksWithEmbeddings(version, chunks, vectors);
    const insertMs = Date.now() - insertStart;

    await ensureVersionAlive(versionId);
    await prisma.documentVersion.updateMany({
      where: { id: versionId },
      data: { stage: "summarizing" },
    });

    const previousVersion =
      version.document.currentVersionId && version.document.currentVersionId !== versionId
        ? await prisma.documentVersion.findFirst({
            where: { id: version.document.currentVersionId, userId: version.userId },
            select: { watchOuts: true },
          })
        : null;

    let overviewMs = 0;
    let watchOutsMs = 0;
    let diffMs = 0;

    const [overview, watchOuts] = await Promise.all([
      (async () => {
        const s = Date.now();
        const res = await generateDocumentOverview(version.document.title, parsed.pages);
        overviewMs = Date.now() - s;
        return res;
      })(),
      (async () => {
        const s = Date.now();
        const res = await generateDocumentWatchOuts({
          documentId: version.documentId,
          versionId: version.id,
          versionNumber: version.versionNumber,
          title: version.document.title,
          pages: parsed.pages,
          chunks,
          previousWatchOuts: parseStoredWatchOuts(previousVersion?.watchOuts),
        });
        watchOutsMs = Date.now() - s;
        return res;
      })(),
      (async () => {
        const s = Date.now();
        const preparedDiff = await prepareVersionDiff({
          fromVersionId: version.document.currentVersionId,
          toVersionId: versionId,
          documentId: version.documentId,
          userId: version.userId,
          newChunks: chunks,
        });
        if (preparedDiff) {
          await buildAndSaveVersionChangeSummary(preparedDiff).catch(() => undefined);
        }
        diffMs = Date.now() - s;
      })(),
    ]);

    await ensureVersionAlive(versionId);
    const swapStart = Date.now();
    await prisma.$transaction(async (tx) => {
      const fresh = await tx.documentVersion.findUnique({
        where: { id: versionId },
        select: {
          id: true,
          documentId: true,
          document: { select: { id: true, currentVersionId: true } },
        },
      });
      if (!fresh) {
        throw new AbortedDeletionError();
      }

      const oldVersionId = fresh.document.currentVersionId;
      await tx.document.update({
        where: { id: fresh.documentId },
        data: { currentVersionId: fresh.id },
      });

      await tx.documentVersion.update({
        where: { id: fresh.id },
        data: {
          status: "READY",
          stage: null,
          pageCount: parsed.pageCount,
          parseStats: parsed.parseStats as unknown as Prisma.InputJsonValue,
          overview: overview ? (overview as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          watchOuts: watchOuts as unknown as Prisma.InputJsonValue,
          errorCode: null,
          errorMessage: null,
          runAfter: null,
          readyAt: new Date(),
        },
      });

      if (oldVersionId && oldVersionId !== fresh.id) {
        await tx.documentVersion.update({
          where: { id: oldVersionId },
          data: { status: "SUPERSEDED" },
        });
        await tx.chunk.deleteMany({ where: { versionId: oldVersionId } });
        await tx.keyDate.deleteMany({ where: { userId: version.userId, versionId: oldVersionId } });
      }
    });
    const swapMs = Date.now() - swapStart;

    // One provider was down during upload: the version is already usable (the other column
    // searches fine), so finish READY and let a job fill the gap instead of failing the upload.
    const missingSide =
      (vectors.primary === null && isProviderConfigured("gemini")) ||
      (vectors.alt === null && isProviderConfigured("openai"));
    if (missingSide) {
      await enqueueJob(version.userId, "EMBED_BACKFILL", versionId).catch(() => undefined);
    }

    // The document is already live: failing to queue only leaves it "not scanned".
    await enqueueJob(version.userId, "KEY_DATES", versionId).catch(() => {
      logger.warn({ versionId, documentId }, "Could not queue the key dates scan");
    });

    logger.info(
      {
        versionId,
        documentId,
        pageCount: parsed.pageCount,
        chunkCount: chunks.length,
        unreadPageCount: parsed.parseStats.unreadPages?.length ?? 0,
        skippedVisionPageCount: parsed.parseStats.skippedVisionPages?.length ?? 0,
        parsingMs,
        visionMs,
        embeddingMs,
        insertMs,
        overviewMs,
        watchOutsMs,
        diffMs,
        swapMs,
        durationMs: Date.now() - startedAt,
      },
      "Document version ready",
    );
  } catch (err) {
    if (err instanceof AbortedDeletionError) {
      await prisma.chunk.deleteMany({ where: { versionId } }).catch(() => undefined);
      logger.info({ versionId, documentId }, "Ingestion aborted because resource was deleted");
      return;
    }

    const dailyQuota = isTerminalQuotaError(err);
    const retryable =
      err instanceof IngestionError
        ? RETRYABLE_INGESTION_CODES.has(err.code)
        : isRetryableAsyncError(err);

    if (!dailyQuota && attempts < MAX_BACKGROUND_ATTEMPTS && retryable) {
      const delayMs = computeBackoffDelayMs(attempts, err);
      const runAfter = new Date(Date.now() + delayMs);
      await prisma.chunk.deleteMany({ where: { versionId } }).catch(() => undefined);
      await prisma.documentVersion
        .updateMany({
          where: { id: versionId },
          data: {
            status: "QUEUED",
            stage: null,
            runAfter,
            errorCode: null,
            errorMessage: null,
          },
        })
        .catch(() => undefined);

      logger.warn(
        { versionId, documentId, attempts, delayMs, durationMs: Date.now() - startedAt },
        "Document version transient failure; scheduled retry",
      );
      return;
    }

    const errorCode = dailyQuota
      ? "AI_QUOTA_EXCEEDED"
      : err instanceof IngestionError
        ? err.code
        : "INGESTION_FAILED";
    const errorMessage = dailyQuota
      ? "AI service daily limit reached. Please try again later."
      : err instanceof IngestionError
        ? err.message
        : "Document processing failed. Please try again.";

    await prisma.chunk.deleteMany({ where: { versionId } }).catch(() => undefined);
    await prisma.documentVersion
      .updateMany({
        where: { id: versionId },
        data: {
          status: "FAILED",
          stage: null,
          runAfter: null,
          errorCode,
          errorMessage,
        },
      })
      .catch(() => undefined);

    logger.warn(
      { versionId, documentId, errorCode, durationMs: Date.now() - startedAt },
      "Document version failed",
    );
  }
}
