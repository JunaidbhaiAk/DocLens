import { Prisma } from "@prisma/client";
import { env } from "../env.js";
import { embedQuery } from "../lib/embeddings.js";
import { rerankChunks } from "../lib/llm.js";
import { logger } from "../lib/logger.js";
import { normalizeText } from "../lib/normalizeText.js";
import { prisma } from "../lib/prisma.js";
import { formatSourcesBlock } from "./prompts.js";
import { applyRerankOrder, bestExcerpt, mergeRanked, selectChunks } from "./retrievalRank.js";

const CANDIDATE_LIMIT = 30;
const MAX_CHUNKS_PER_DOC = 5;
const RERANK_EXCERPT_CHARS = 400;

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  versionNumber: number;
  content: string;
  sectionPath: string | null;
  pageStart: number | null;
  pageEnd: number | null;
}

interface VectorCandidateRow extends RetrievedChunk {
  similarity: number;
}

interface KeywordCandidateRow extends RetrievedChunk {
  rank: number;
}

export type RetrievalMode = "vector" | "vector-alt" | "keyword-only";

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  bestSimilarity: number;
  keywordCount: number;
  /** Not-found threshold for the vector column that answered (Gemini and NIM scores differ). */
  minRelevance: number;
  retrievalMode: RetrievalMode;
  timing: {
    embedMs: number;
    sqlMs: number;
    rerankMs: number;
  };
}

type QueryEmbedding = NonNullable<Awaited<ReturnType<typeof embedQuery>>>;

async function searchVectors(
  userId: string,
  embedded: QueryEmbedding,
  scopeFilter: Prisma.Sql,
): Promise<VectorCandidateRow[]> {
  const vecStr = `[${embedded.vector.join(",")}]`;
  // Fixed fragments, not user input: one per vector column.
  const col = embedded.column === "embedding" ? Prisma.sql`c."embedding"` : Prisma.sql`c."embeddingAlt"`;
  return prisma.$queryRaw<VectorCandidateRow[]>`
    SELECT
      c.id AS "chunkId",
      c."documentId",
      c."versionId",
      d.title AS "documentTitle",
      dv."versionNumber",
      c.content,
      c."sectionPath",
      c."pageStart",
      c."pageEnd",
      (1 - (${col} <=> ${vecStr}::vector))::float AS similarity
    FROM "Chunk" c
    JOIN "Document" d ON d.id = c."documentId" AND d."currentVersionId" = c."versionId"
    JOIN "DocumentVersion" dv ON dv.id = c."versionId"
    WHERE c."userId" = ${userId}::uuid
      ${scopeFilter}
      AND ${col} IS NOT NULL
    ORDER BY ${col} <=> ${vecStr}::vector ASC
    LIMIT ${CANDIDATE_LIMIT}
  `;
}

/**
 * Lets the fast model reorder the best candidates. It can only reorder: anything wrong with the call
 * or its answer keeps the given order, and it never costs more than RERANK_TIMEOUT_MS.
 */
async function rerank(
  query: string,
  ranked: RetrievedChunk[],
  signal?: AbortSignal,
): Promise<RetrievedChunk[]> {
  const candidates = ranked.slice(0, env.RERANK_CANDIDATES);
  const startedAt = Date.now();
  const sourcesBlock = formatSourcesBlock(
    candidates.map((chunk, index) => ({
      ...chunk,
      id: index + 1,
      content: bestExcerpt(chunk.content, query, RERANK_EXCERPT_CHARS),
    })),
  );
  const ids = await rerankChunks({ question: query, sourcesBlock, ...(signal ? { signal } : {}) });
  const reordered = ids && applyRerankOrder(candidates, ids.map((id) => id - 1));
  logger.info(
    { candidates: candidates.length, applied: Boolean(reordered), rerankMs: Date.now() - startedAt },
    "Rerank finished",
  );
  return reordered ? [...reordered, ...ranked.slice(candidates.length)] : ranked;
}

export async function retrieveChunks(
  userId: string,
  rawQuery: string,
  scopeDocumentIds: string[],
  // Find all asks for the whole RRF candidate list (no per-document limit) to read the likeliest chunks first.
  limits: { topK: number; perDocument: number } = {
    topK: env.RETRIEVAL_TOP_K,
    perDocument: MAX_CHUNKS_PER_DOC,
  },
  // Asked for only by a normal answer: elsewhere the order does not decide what is read.
  rerankFor?: { signal?: AbortSignal },
): Promise<RetrievalResult> {
  // Same normalization as the stored text, so look-alike hyphens and ligatures still match.
  const query = normalizeText(rawQuery);
  const embedStart = Date.now();
  // null = every embedding provider is down: keyword-only search still answers literal matches.
  const embedded = await embedQuery(query);
  const embedMs = Date.now() - embedStart;
  const retrievalMode: RetrievalMode =
    embedded === null ? "keyword-only" : embedded.column === "embedding" ? "vector" : "vector-alt";
  const minRelevance = embedded?.column === "embeddingAlt" ? env.MIN_RELEVANCE_ALT : env.MIN_RELEVANCE;
  const scopeFilter =
    scopeDocumentIds.length > 0
      ? Prisma.sql`AND c."documentId" = ANY(${scopeDocumentIds}::uuid[])`
      : Prisma.empty;

  const sqlStart = Date.now();
  const [vectorRows, keywordRows] = await Promise.all([
    embedded ? searchVectors(userId, embedded, scopeFilter) : Promise.resolve([]),
    prisma.$queryRaw<KeywordCandidateRow[]>`
      SELECT
        c.id AS "chunkId",
        c."documentId",
        c."versionId",
        d.title AS "documentTitle",
        dv."versionNumber",
        c.content,
        c."sectionPath",
        c."pageStart",
        c."pageEnd",
        ts_rank_cd(to_tsvector('simple', c."embedText"), websearch_to_tsquery('simple', ${query}))::float AS rank
      FROM "Chunk" c
      JOIN "Document" d ON d.id = c."documentId" AND d."currentVersionId" = c."versionId"
      JOIN "DocumentVersion" dv ON dv.id = c."versionId"
      WHERE c."userId" = ${userId}::uuid
        ${scopeFilter}
        AND to_tsvector('simple', c."embedText") @@ websearch_to_tsquery('simple', ${query})
      ORDER BY rank DESC
      LIMIT ${CANDIDATE_LIMIT}
    `,
  ]);
  const sqlMs = Date.now() - sqlStart;

  const bestSimilarity = vectorRows[0]?.similarity ?? 0;
  const keywordCount = keywordRows.length;

  let ranked = mergeRanked(query, [vectorRows, keywordRows]);
  const rerankStart = Date.now();
  if (rerankFor && env.RERANK_ENABLED && ranked.length > limits.topK) {
    ranked = await rerank(query, ranked, rerankFor.signal);
  }
  const rerankMs = Date.now() - rerankStart;

  return {
    chunks: selectChunks(ranked, limits),
    bestSimilarity,
    keywordCount,
    minRelevance,
    retrievalMode,
    timing: { embedMs, sqlMs, rerankMs },
  };
}

/**
 * Every current chunk matched by `scopeFilter` (all of the user's documents, or the listed ones),
 * when together they fit in `maxTokens`. Null means "use normal retrieval": too big, or nothing
 * found. Needs no embedding, so it works even when every embedding provider is down.
 */
async function getWholeScopeChunks(
  userId: string,
  scopeFilter: Prisma.Sql,
  maxTokens: number,
): Promise<RetrievedChunk[] | null> {
  const totals = await prisma.$queryRaw<Array<{ tokens: number | null }>>`
    SELECT COALESCE(SUM(c."tokenCount"), 0)::int AS tokens
    FROM "Chunk" c
    JOIN "Document" d ON d.id = c."documentId" AND d."currentVersionId" = c."versionId"
    WHERE c."userId" = ${userId}::uuid
      ${scopeFilter}
  `;
  const tokens = totals[0]?.tokens ?? 0;
  if (tokens === 0 || tokens > maxTokens) {
    return null;
  }

  return prisma.$queryRaw<RetrievedChunk[]>`
    SELECT
      c.id AS "chunkId",
      c."documentId",
      c."versionId",
      d.title AS "documentTitle",
      dv."versionNumber",
      c.content,
      c."sectionPath",
      c."pageStart",
      c."pageEnd"
    FROM "Chunk" c
    JOIN "Document" d ON d.id = c."documentId" AND d."currentVersionId" = c."versionId"
    JOIN "DocumentVersion" dv ON dv.id = c."versionId"
    WHERE c."userId" = ${userId}::uuid
      ${scopeFilter}
    ORDER BY c."documentId" ASC, c."chunkIndex" ASC
  `;
}

/** Explicit scope (documents or a folder): null when `scopeDocumentIds` is empty (TECH-04). */
export async function getSmallScopeChunks(
  userId: string,
  scopeDocumentIds: string[],
  maxTokens: number,
): Promise<RetrievedChunk[] | null> {
  if (scopeDocumentIds.length === 0) {
    return null;
  }
  return getWholeScopeChunks(
    userId,
    Prisma.sql`AND c."documentId" = ANY(${scopeDocumentIds}::uuid[])`,
    maxTokens,
  );
}

/** Library-wide chat: every ready document of this user, when all of it is small (TECH-06 F4). */
export async function getSmallLibraryChunks(
  userId: string,
  maxTokens: number,
): Promise<RetrievedChunk[] | null> {
  return getWholeScopeChunks(userId, Prisma.empty, maxTokens);
}

export interface FindAllChunkList {
  /** At most `cap` chunks: `ranked` first, then the rest by document and chunk index. */
  chunks: RetrievedChunk[];
  /** Every current chunk in scope, before the cap. */
  total: number;
  /** Documents in scope that have current chunks. */
  documents: number;
}

/**
 * Find all (F3): the chunks to read, with exactly the section 7.2 filter. `ranked` comes from
 * `retrieveChunks` (same filter), so it only decides the order the cap cuts in.
 */
export async function listFindAllChunks(
  userId: string,
  scopeDocumentIds: string[],
  ranked: RetrievedChunk[],
  cap: number,
): Promise<FindAllChunkList> {
  const scopeFilter =
    scopeDocumentIds.length > 0
      ? Prisma.sql`AND c."documentId" = ANY(${scopeDocumentIds}::uuid[])`
      : Prisma.empty;

  const counts = await prisma.$queryRaw<Array<{ total: number; documents: number }>>`
    SELECT COUNT(*)::int AS total, COUNT(DISTINCT c."documentId")::int AS documents
    FROM "Chunk" c
    JOIN "Document" d ON d.id = c."documentId" AND d."currentVersionId" = c."versionId"
    WHERE c."userId" = ${userId}::uuid
      ${scopeFilter}
  `;
  const total = counts[0]?.total ?? 0;
  const documents = counts[0]?.documents ?? 0;

  const head = ranked.slice(0, cap);
  const room = cap - head.length;
  if (room <= 0 || total <= head.length) {
    return { chunks: head, total, documents };
  }

  const headIds = head.map((c) => c.chunkId);
  const rest = await prisma.$queryRaw<RetrievedChunk[]>`
    SELECT
      c.id AS "chunkId",
      c."documentId",
      c."versionId",
      d.title AS "documentTitle",
      dv."versionNumber",
      c.content,
      c."sectionPath",
      c."pageStart",
      c."pageEnd"
    FROM "Chunk" c
    JOIN "Document" d ON d.id = c."documentId" AND d."currentVersionId" = c."versionId"
    JOIN "DocumentVersion" dv ON dv.id = c."versionId"
    WHERE c."userId" = ${userId}::uuid
      ${scopeFilter}
      AND c.id <> ALL(${headIds}::uuid[])
    ORDER BY c."documentId" ASC, c."chunkIndex" ASC
    LIMIT ${room}
  `;
  return { chunks: [...head, ...rest], total, documents };
}

export async function getVersionChunksForDiff(userId: string, versionId: string) {
  return prisma.chunk.findMany({
    where: { versionId, userId },
    orderBy: { chunkIndex: "asc" },
    select: {
      kind: true,
      content: true,
      sectionPath: true,
      pageStart: true,
      pageEnd: true,
      chunkIndex: true,
    },
  });
}

export async function getLiveTextsByVersionIds(
  userId: string,
  versionIds: string[],
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(versionIds));
  const result = new Map<string, string>();
  if (uniqueIds.length === 0) {
    return result;
  }

  const rows = await prisma.chunk.findMany({
    where: { userId, versionId: { in: uniqueIds } },
    orderBy: [{ versionId: "asc" }, { chunkIndex: "asc" }],
    select: { versionId: true, content: true },
  });

  const grouped = new Map<string, string[]>();
  for (const row of rows) {
    const list = grouped.get(row.versionId) ?? [];
    list.push(row.content);
    grouped.set(row.versionId, list);
  }

  for (const [verId, contents] of grouped.entries()) {
    result.set(verId, contents.join("\n\n"));
  }
  return result;
}
