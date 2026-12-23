import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import type { ParsedDocument } from "./types.js";

const KEPT_DAYS = 7;

const pageNumbers = z.array(z.number().int().positive());
const storedSchema = z.object({
  complete: z.boolean(),
  pageCount: z.number().int().nullable(),
  pages: z.array(z.object({ page: z.number().int().nullable(), markdown: z.string() })),
  parseStats: z.object({
    totalPages: z.number().int().nullable(),
    visionPages: pageNumbers,
    fallbackPages: pageNumbers,
    imagePages: pageNumbers,
    skippedVisionPages: pageNumbers.optional(),
    unreadPages: pageNumbers.optional(),
    visionDurationMs: z.number().optional(),
    visionProviders: z.object({ gemini: z.number(), openai: z.number() }).optional(),
    skippedImages: z.number().optional(),
  }),
});

export interface StoredText {
  /** False: only the scanned pages read so far. */
  complete: boolean;
  document: ParsedDocument;
}

export async function saveParsedText(
  tx: Prisma.TransactionClient,
  owner: { userId: string; versionId: string },
  text: StoredText,
): Promise<void> {
  const { pageCount, pages, parseStats } = text.document;
  const data = {
    complete: text.complete,
    pageCount,
    pages: pages as unknown as Prisma.InputJsonValue,
    parseStats: parseStats as unknown as Prisma.InputJsonValue,
  };
  await tx.parsedText.upsert({
    where: { versionId: owner.versionId, userId: owner.userId },
    create: { ...owner, ...data },
    update: data,
  });
}

/** A row that no longer matches the schema counts as absent: the file is then read again. */
export async function loadParsedText(userId: string, versionId: string): Promise<StoredText | null> {
  const row = await prisma.parsedText.findFirst({
    where: { userId, versionId },
    select: { complete: true, pageCount: true, pages: true, parseStats: true },
  });
  const parsed = storedSchema.safeParse(row);
  if (!parsed.success) return null;
  const { complete, ...document } = parsed.data;
  return { complete, document };
}

/** Drops text nothing will read again: its version is settled with no job left, or it is too old. */
export async function sweepParsedText(): Promise<void> {
  await prisma.$executeRaw`
    DELETE FROM "ParsedText" p
    WHERE p."createdAt" < (NOW() AT TIME ZONE 'UTC') - ${KEPT_DAYS} * INTERVAL '1 day'
      OR EXISTS (
        SELECT 1 FROM "DocumentVersion" v
        WHERE v."id" = p."versionId" AND v."userId" = p."userId"
          AND v."status" IN ('READY', 'SUPERSEDED', 'FAILED')
          AND NOT EXISTS (
            SELECT 1 FROM "Job" j
            WHERE j."targetId" = v."id" AND j."userId" = v."userId"
              AND j."status" IN ('QUEUED', 'RUNNING')
          )
      )
  `;
}
