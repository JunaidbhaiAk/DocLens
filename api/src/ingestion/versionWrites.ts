import { Prisma } from "@prisma/client";
import { type ClaimedJob, commitJob } from "../jobs/jobLease.js";
import { createJobInTx } from "../jobs/jobStore.js";
import type { FollowUpJob } from "../jobs/jobRunner.js";
import type { DocumentOverview } from "../lib/llm.js";
import { isProviderConfigured } from "../lib/providerHealth.js";
import type { DocumentEmbeddings } from "../lib/embeddings.js";
import { type BuiltChangeSummary, saveVersionChangeSummary } from "./changeSummary.js";
import type { ParsedDocument } from "./types.js";
import type { DocumentWatchOutsData } from "./watchOuts.js";

export interface VersionResults {
  parsed: ParsedDocument;
  vectors: DocumentEmbeddings;
  overview: DocumentOverview | null;
  watchOuts: DocumentWatchOutsData;
  changeSummary: BuiltChangeSummary | null;
}

/** A finished version keeps its state whatever a later run of its job does. */
const unfinished = (job: ClaimedJob) => ({
  id: job.targetId,
  userId: job.userId,
  status: { notIn: ["READY" as const, "SUPERSEDED" as const] },
});

/**
 * False when the version is gone. Taken before any chunk or version row, the order a deletion locks
 * them in: otherwise the two can deadlock.
 */
async function lockDocument(tx: Prisma.TransactionClient, job: ClaimedJob): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT d."id"
    FROM "DocumentVersion" v
    JOIN "Document" d ON d."id" = v."documentId"
    WHERE v."id" = ${job.targetId}::uuid AND v."userId" = ${job.userId}::uuid
    FOR KEY SHARE OF d
  `;
  return rows.length > 0;
}

async function deletePartialChunks(tx: Prisma.TransactionClient, job: ClaimedJob): Promise<void> {
  await tx.chunk.deleteMany({
    where: { userId: job.userId, versionId: job.targetId, version: unfinished(job) },
  });
}

export async function requeueVersion(
  tx: Prisma.TransactionClient,
  job: ClaimedJob,
  runAfter: Date,
): Promise<void> {
  if (!(await lockDocument(tx, job))) return;
  await deletePartialChunks(tx, job);
  await tx.documentVersion.updateMany({
    where: unfinished(job),
    data: { status: "QUEUED", stage: null, runAfter, errorCode: null, errorMessage: null },
  });
}

export async function failVersion(
  tx: Prisma.TransactionClient,
  job: ClaimedJob,
  errorCode: string,
  errorMessage: string,
): Promise<void> {
  if (!(await lockDocument(tx, job))) return;
  await deletePartialChunks(tx, job);
  await tx.documentVersion.updateMany({
    where: unfinished(job),
    data: { status: "FAILED", stage: null, runAfter: null, errorCode, errorMessage },
  });
}

/** A step's write. Throws if the version was deleted, so no further step is paid for. */
export async function commitToVersion(
  job: ClaimedJob,
  signal: AbortSignal,
  write: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<void> {
  signal.throwIfAborted();
  await commitJob(job, async (tx) => {
    if (!(await lockDocument(tx, job))) throw new Error("The version was deleted");
    await write(tx);
  });
}

async function createFollowUps(
  tx: Prisma.TransactionClient,
  job: ClaimedJob,
  vectors: DocumentEmbeddings,
): Promise<FollowUpJob[]> {
  // One provider was down during upload: the version is already usable (the other column searches
  // fine), so finish READY and let a job fill the gap instead of failing the upload.
  const missingSide =
    (vectors.primary === null && isProviderConfigured("gemini")) ||
    (vectors.alt === null && isProviderConfigured("openai"));
  const types = missingSide ? (["EMBED_BACKFILL", "KEY_DATES"] as const) : (["KEY_DATES"] as const);
  const jobs: FollowUpJob[] = [];
  for (const type of types) {
    jobs.push((await createJobInTx(tx, job.userId, type, job.targetId)).job);
  }
  return jobs;
}

/** Makes the version current. Runs in the transaction that completes its job. */
export async function goLive(
  tx: Prisma.TransactionClient,
  job: ClaimedJob,
  documentId: string,
  results: VersionResults,
): Promise<FollowUpJob[]> {
  // The row lock makes a deletion or a key dates scan wait for the swap, or the swap for it.
  const documents = await tx.$queryRaw<Array<{ currentVersionId: string | null }>>`
    SELECT "currentVersionId" FROM "Document"
    WHERE "id" = ${documentId}::uuid AND "userId" = ${job.userId}::uuid
    FOR UPDATE
  `;
  const document = documents[0];
  const alive = await tx.documentVersion.findFirst({ where: unfinished(job), select: { id: true } });
  if (!document || !alive) return [];

  if (results.changeSummary) await saveVersionChangeSummary(tx, results.changeSummary);
  await tx.document.update({ where: { id: documentId }, data: { currentVersionId: job.targetId } });
  const { parsed, overview, watchOuts } = results;
  await tx.documentVersion.update({
    where: { id: job.targetId },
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
  await supersede(tx, job, document.currentVersionId);
  return createFollowUps(tx, job, results.vectors);
}

async function supersede(
  tx: Prisma.TransactionClient,
  job: ClaimedJob,
  oldVersionId: string | null,
): Promise<void> {
  if (!oldVersionId || oldVersionId === job.targetId) return;
  await tx.documentVersion.update({ where: { id: oldVersionId }, data: { status: "SUPERSEDED" } });
  await tx.chunk.deleteMany({ where: { userId: job.userId, versionId: oldVersionId } });
  await tx.keyDate.deleteMany({ where: { userId: job.userId, versionId: oldVersionId } });
}
