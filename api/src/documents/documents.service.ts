import { randomUUID } from "node:crypto";
import { env } from "../env.js";
import { FILE_INFECTED_MESSAGE } from "../ingestion/scanStep.js";
import { parseStoredWatchOuts } from "../ingestion/watchOuts.js";
import { notifyJob } from "../jobs/queue.js";
import { createJobInTx, findLatestJob } from "../jobs/jobStore.js";
import {
  buildFolderBreadcrumbs,
  listUserFolderRecords,
  verifyOwnedFolder,
} from "../folders/folders.helpers.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import { cleanupTempFile, removeFileIfExists, saveUploadedFile } from "../lib/storage.js";
import {
  deleteOwnedDocument,
  deleteOwnedVersion,
  getCitedCountsByDocument,
  getCitedCountsByVersion,
} from "./documentDeletion.js";
import {
  type DocumentListDto,
  documentSelect,
  mapChangeMeta,
  readNoticesFromParseStats,
} from "./documentDtos.js";
import { loadDocumentListDtos, toSingleDocumentListDto } from "./documentList.js";
import { deriveDocumentTitle, validateUploadedFile } from "./uploadValidation.js";

export type { DocumentListDto, VersionSummaryDto } from "./documentDtos.js";

export async function getOwnedDocument(userId: string, documentId: string) {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: {
      id: true,
      title: true,
      currentVersionId: true,
      currentVersion: { select: { id: true, sha256: true } },
      versions: {
        orderBy: { versionNumber: "desc" },
        select: { id: true, versionNumber: true, status: true, storageKey: true },
      },
    },
  });

  if (!doc) {
    throw new AppError(404, "NOT_FOUND", "Document not found.");
  }
  return doc;
}

export async function listDocuments(userId: string): Promise<DocumentListDto[]> {
  return loadDocumentListDtos(userId, () =>
    prisma.document.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      select: documentSelect,
    }),
  );
}

export async function createDocument(
  userId: string,
  file: Express.Multer.File | undefined,
  folderId?: string | null,
): Promise<DocumentListDto> {
  if (!file) {
    throw new AppError(400, "MISSING_FILE", "Please choose a file to upload.");
  }

  let storedKey: string | null = null;
  try {
    if (folderId) {
      await verifyOwnedFolder(userId, folderId);
    }

    const existingCount = await prisma.document.count({ where: { userId } });
    if (existingCount >= env.MAX_DOCS_PER_USER) {
      throw new AppError(
        400,
        "DOC_LIMIT_REACHED",
        `Document limit of ${env.MAX_DOCS_PER_USER} reached.`,
      );
    }

    const validated = await validateUploadedFile(file.path, file.originalname);
    const documentId = randomUUID();
    const versionId = randomUUID();
    const title = deriveDocumentTitle(file.originalname);

    storedKey = await saveUploadedFile(file.path, userId, versionId);

    const { created, job } = await prisma.$transaction(async (tx) => {
      const document = await tx.document.create({
        data: {
          id: documentId,
          userId,
          folderId: folderId ?? null,
          title,
          versions: {
            create: {
              id: versionId,
              userId,
              versionNumber: 1,
              status: "QUEUED",
              storageKey: storedKey as string,
              mimeType: validated.mimeType,
              sizeBytes: validated.sizeBytes,
              sha256: validated.sha256,
            },
          },
        },
        select: documentSelect,
      });
      const queued = await createJobInTx(tx, userId, "PROCESS_VERSION", versionId);
      return { created: document, job: queued.job };
    });

    // Saved: whatever fails from here on, the file belongs to a document that exists.
    storedKey = null;
    await notifyJob(job);
    return await toSingleDocumentListDto(userId, created);
  } catch (err) {
    if (storedKey) {
      await removeFileIfExists(storedKey);
    }
    throw err;
  } finally {
    await cleanupTempFile(file.path);
  }
}

export async function createDocumentVersion(
  userId: string,
  documentId: string,
  file: Express.Multer.File | undefined,
): Promise<DocumentListDto> {
  if (!file) {
    throw new AppError(400, "MISSING_FILE", "Please choose a file to upload.");
  }

  let storedKey: string | null = null;
  try {
    const doc = await getOwnedDocument(userId, documentId);
    const hasInFlight = doc.versions.some(
      (v) => v.status === "QUEUED" || v.status === "PROCESSING",
    );
    if (hasInFlight) {
      throw new AppError(
        409,
        "VERSION_PROCESSING",
        "A version of this document is already processing.",
      );
    }

    const validated = await validateUploadedFile(file.path, file.originalname);
    if (doc.currentVersion && doc.currentVersion.sha256 === validated.sha256) {
      throw new AppError(409, "DUPLICATE_VERSION", "This file is identical to the current version.");
    }

    const latestNum = doc.versions[0]?.versionNumber ?? 0;
    const versionId = randomUUID();
    storedKey = await saveUploadedFile(file.path, userId, versionId);

    const { updated, job } = await prisma.$transaction(async (tx) => {
      await tx.documentVersion.create({
        data: {
          id: versionId,
          documentId: doc.id,
          userId,
          versionNumber: latestNum + 1,
          status: "QUEUED",
          storageKey: storedKey as string,
          mimeType: validated.mimeType,
          sizeBytes: validated.sizeBytes,
          sha256: validated.sha256,
        },
      });

      const queued = await createJobInTx(tx, userId, "PROCESS_VERSION", versionId);
      const document = await tx.document.update({
        where: { id: doc.id },
        data: { updatedAt: new Date() },
        select: documentSelect,
      });
      return { updated: document, job: queued.job };
    });

    // Saved: whatever fails from here on, the file belongs to a document that exists.
    storedKey = null;
    await notifyJob(job);
    return await toSingleDocumentListDto(userId, updated);
  } catch (err) {
    if (storedKey) {
      await removeFileIfExists(storedKey);
    }
    throw err;
  } finally {
    await cleanupTempFile(file.path);
  }
}

export async function updateDocument(
  userId: string,
  documentId: string,
  input: { title?: string; folderId?: string | null },
): Promise<DocumentListDto> {
  await getOwnedDocument(userId, documentId);
  if (input.folderId) {
    await verifyOwnedFolder(userId, input.folderId);
  }

  const updated = await prisma.document.update({
    where: { id: documentId },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
    },
    select: documentSelect,
  });

  return toSingleDocumentListDto(userId, updated);
}

export async function getDocumentDetail(userId: string, documentId: string) {
  // Read jobs before the document: a job finishing in between then shows RUNNING with fresh data
  // (next poll fixes it), never COMPLETED with a stale snapshot (UI stops polling).
  const head = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: { currentVersionId: true },
  });
  const [overviewJob, watchOutsJob, changeSummaryJob] = await Promise.all([
    head?.currentVersionId
      ? findLatestJob(userId, "OVERVIEW", head.currentVersionId)
      : Promise.resolve(null),
    head?.currentVersionId
      ? findLatestJob(userId, "WATCH_OUTS", head.currentVersionId)
      : Promise.resolve(null),
    head?.currentVersionId
      ? findLatestJob(userId, "CHANGE_SUMMARY", head.currentVersionId)
      : Promise.resolve(null),
  ]);

  const doc = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: {
      id: true,
      title: true,
      folderId: true,
      currentVersionId: true,
      createdAt: true,
      updatedAt: true,
      versions: {
        orderBy: { versionNumber: "desc" },
        select: {
          id: true,
          versionNumber: true,
          status: true,
          stage: true,
          runAfter: true,
          mimeType: true,
          sizeBytes: true,
          pageCount: true,
          scannedAt: true,
          parseStats: true,
          overview: true,
          watchOuts: true,
          errorCode: true,
          errorMessage: true,
          readyAt: true,
          createdAt: true,
          changeSummaryTo: {
            select: {
              id: true,
              status: true,
              totalChanges: true,
              mostlyChanged: true,
              createdAt: true,
            },
          },
        },
      },
    },
  });

  if (!doc) {
    throw new AppError(404, "NOT_FOUND", "Document not found.");
  }

  const [versionCitedMap, docCitedMap, folderRecords, conversations] =
    await Promise.all([
      getCitedCountsByVersion(doc.versions.map((v) => v.id)),
      getCitedCountsByDocument([doc.id]),
      doc.folderId ? listUserFolderRecords(userId) : Promise.resolve([]),
      prisma.conversation.findMany({
        where: { userId, scopeDocumentIds: { has: doc.id } },
        orderBy: { updatedAt: "desc" },
        take: 25,
        select: {
          id: true,
          title: true,
          folderId: true,
          scopeDocumentIds: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    ]);

  const breadcrumbs = doc.folderId
    ? buildFolderBreadcrumbs(new Map(folderRecords.map((r) => [r.id, r])), doc.folderId)
    : [];

  return {
    ...doc,
    breadcrumbs,
    conversations,
    overviewJob,
    watchOutsJob,
    changeSummaryJob,
    citedMessageCount: docCitedMap.get(doc.id) ?? 0,
    versions: doc.versions.map((v) => ({
      id: v.id,
      versionNumber: v.versionNumber,
      status: v.status,
      stage: v.stage,
      runAfter: v.runAfter,
      mimeType: v.mimeType,
      sizeBytes: v.sizeBytes,
      pageCount: v.pageCount,
      scannedAt: v.scannedAt,
      parseStats: v.parseStats,
      ...readNoticesFromParseStats(v.parseStats),
      overview: v.overview,
      watchOuts: parseStoredWatchOuts(v.watchOuts),
      errorCode: v.errorCode,
      errorMessage: v.errorMessage,
      readyAt: v.readyAt,
      createdAt: v.createdAt,
      citedMessageCount: versionCitedMap.get(v.id) ?? 0,
      changeSummary: mapChangeMeta(v.changeSummaryTo),
    })),
  };
}

export async function getOwnedVersionFile(
  userId: string,
  documentId: string,
  versionId: string,
) {
  const version = await prisma.documentVersion.findFirst({
    where: { id: versionId, documentId, userId },
    select: {
      id: true,
      storageKey: true,
      mimeType: true,
      sizeBytes: true,
      scannedAt: true,
      errorCode: true,
    },
  });

  if (!version) {
    throw new AppError(404, "NOT_FOUND", "Document version not found.");
  }
  if (version.errorCode === "FILE_INFECTED") {
    throw new AppError(410, "FILE_INFECTED", FILE_INFECTED_MESSAGE);
  }
  if (!version.scannedAt) {
    throw new AppError(
      409,
      "FILE_NOT_SCANNED",
      "This file is still being checked for viruses. Please try again in a moment.",
    );
  }
  return {
    id: version.id,
    storageKey: version.storageKey,
    mimeType: version.mimeType,
    sizeBytes: version.sizeBytes,
  };
}

export async function deleteDocument(userId: string, documentId: string): Promise<void> {
  const doc = await getOwnedDocument(userId, documentId);
  await deleteOwnedDocument(doc);
}

export async function deleteDocumentVersion(
  userId: string,
  documentId: string,
  versionId: string,
): Promise<void> {
  const doc = await getOwnedDocument(userId, documentId);
  await deleteOwnedVersion(doc, versionId);
}
