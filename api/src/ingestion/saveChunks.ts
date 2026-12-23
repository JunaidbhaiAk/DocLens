import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { DocumentEmbeddings } from "../lib/embeddings.js";
import type { ChunkOutput } from "./chunker.js";
import { IngestionError } from "./types.js";

const CHUNK_INSERT_BATCH = 100;

interface VersionIds {
  id: string;
  documentId: string;
  userId: string;
}

function vectorSql(vector: number[] | null | undefined): Prisma.Sql {
  return vector ? Prisma.sql`${`[${vector.join(",")}]`}::vector` : Prisma.sql`NULL`;
}

function chunkRow(
  version: VersionIds,
  chunk: ChunkOutput,
  vectors: DocumentEmbeddings,
  index: number,
): Prisma.Sql {
  // A side that failed (or whose provider is down) stays NULL; the backfill job fills it later.
  // A chunk one provider refused (422) may have no vector at all: keyword search still finds it.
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
    ${vectorSql(vectors.primary?.[index])},
    ${vectorSql(vectors.alt?.[index])}
  )`;
}

/** Replaces the version's chunks, so a rerun never duplicates them. */
export async function replaceChunks(
  tx: Prisma.TransactionClient,
  version: VersionIds,
  chunks: ChunkOutput[],
  vectors: DocumentEmbeddings,
): Promise<void> {
  if (!chunks.some((_, i) => vectors.primary?.[i] || vectors.alt?.[i])) {
    throw new IngestionError("EMBEDDING_FAILED", "Embedding generation failed.");
  }
  await tx.chunk.deleteMany({ where: { userId: version.userId, versionId: version.id } });
  for (let i = 0; i < chunks.length; i += CHUNK_INSERT_BATCH) {
    const rows = chunks
      .slice(i, i + CHUNK_INSERT_BATCH)
      .map((chunk, offset) => chunkRow(version, chunk, vectors, i + offset));
    await tx.$executeRaw(
      Prisma.sql`INSERT INTO "Chunk" ("id", "documentId", "versionId", "userId", "chunkIndex", "kind", "content", "embedText", "sectionPath", "pageStart", "pageEnd", "tokenCount", "embedding", "embeddingAlt") VALUES ${Prisma.join(rows)}`,
    );
  }
}
