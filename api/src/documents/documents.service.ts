import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { env } from "../env.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import { cleanupTempFile, removeFileIfExists, saveUploadedFile } from "../lib/storage.js";
import {
  deleteOwnedDocument,
  deleteOwnedVersion,
  getCitedCountsByDocument,
  getCitedCountsByVersion,
} from "./documentDeletion.js";
import { deriveDocumentTitle, validateUploadedFile } from "./uploadValidation.js";

const documentSelect = {
  id: true,
  title: true,
  createdAt: true,
  updatedAt: true,
  currentVersion: {
    select: {
      id: true,
      versionNumber: true,
      status: true,
      stage: true,
      pageCount: true,
      overview: true,
      readyAt: true,
      errorCode: true,
      errorMessage: true,
      createdAt: true,
    },
  },
  versions: {
    orderBy: { versionNumber: "desc" as const },
    take: 1,
    select: {
      id: true,
      versionNumber: true,
      status: true,
      stage: true,
      pageCount: true,
      readyAt: true,
      errorCode: true,
      errorMessage: true,
      createdAt: true,
    },
  },
  _count: {
    select: { versions: true },
  },
} satisfies Prisma.DocumentSelect;

type DocumentRow = Prisma.DocumentGetPayload<{ select: typeof documentSelect }>;

export interface VersionSummaryDto {
  id: string;
  versionNumber: number;
  status: string;
  stage: string | null;
  pageCount: number | null;
  readyAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
}

export interface DocumentListDto {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  versionCount: number;
  citedMessageCount: number;
  suggestedQuestions: string[];
  currentVersion: VersionSummaryDto | null;
  latestVersion: VersionSummaryDto | null;
  pendingVersion: VersionSummaryDto | null;
}

function extractSuggestedQuestions(overview: Prisma.JsonValue | null | undefined): string[] {
  if (
    typeof overview === "object" &&
    overview !== null &&
    "suggestedQuestions" in overview &&
    Array.isArray((overview as { suggestedQuestions?: unknown }).suggestedQuestions)
  ) {
    return (overview as { suggestedQuestions: unknown[] }).suggestedQuestions.filter(
      (q): q is string => typeof q === "string" && q.trim().length > 0,
    );
  }
  return [];
}

function toDocumentListDto(row: DocumentRow, citedMessageCount: number): DocumentListDto {
  const latestVersion = row.versions[0] ?? null;
  const isPending =
    latestVersion !== null &&
    (latestVersion.status === "QUEUED" || latestVersion.status === "PROCESSING");

  const currentVersion = row.currentVersion
    ? {
        id: row.currentVersion.id,
        versionNumber: row.currentVersion.versionNumber,
        status: row.currentVersion.status,
        stage: row.currentVersion.stage,
        pageCount: row.currentVersion.pageCount,
        readyAt: row.currentVersion.readyAt,
        errorCode: row.currentVersion.errorCode,
        errorMessage: row.currentVersion.errorMessage,
        createdAt: row.currentVersion.createdAt,
      }
    : null;

  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    versionCount: row._count.versions,
    citedMessageCount,
    suggestedQuestions: extractSuggestedQuestions(row.currentVersion?.overview),
    currentVersion,
    latestVersion,
    pendingVersion: isPending ? latestVersion : null,
  };
}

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
  const docs = await prisma.document.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    select: documentSelect,
  });

  const citedMap = await getCitedCountsByDocument(docs.map((d) => d.id));
  return docs.map((doc) => toDocumentListDto(doc, citedMap.get(doc.id) ?? 0));
}

export async function createDocument(
  userId: string,
  file: Express.Multer.File | undefined,
): Promise<DocumentListDto> {
  if (!file) {
    throw new AppError(400, "MISSING_FILE", "Please choose a file to upload.");
  }

  let storedKey: string | null = null;
  try {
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

    const created = await prisma.$transaction(async (tx) => {
      return tx.document.create({
        data: {
          id: documentId,
          userId,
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
    });

    return toDocumentListDto(created, 0);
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

    const updated = await prisma.$transaction(async (tx) => {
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

      return tx.document.update({
        where: { id: doc.id },
        data: { updatedAt: new Date() },
        select: documentSelect,
      });
    });

    const citedMap = await getCitedCountsByDocument([doc.id]);
    return toDocumentListDto(updated, citedMap.get(doc.id) ?? 0);
  } catch (err) {
    if (storedKey) {
      await removeFileIfExists(storedKey);
    }
    throw err;
  } finally {
    await cleanupTempFile(file.path);
  }
}

export async function renameDocument(
  userId: string,
  documentId: string,
  title: string,
): Promise<DocumentListDto> {
  await getOwnedDocument(userId, documentId);

  const updated = await prisma.document.update({
    where: { id: documentId },
    data: { title },
    select: documentSelect,
  });

  const citedMap = await getCitedCountsByDocument([documentId]);
  return toDocumentListDto(updated, citedMap.get(documentId) ?? 0);
}

export async function getDocumentDetail(userId: string, documentId: string) {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: {
      id: true,
      title: true,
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
          mimeType: true,
          sizeBytes: true,
          pageCount: true,
          parseStats: true,
          overview: true,
          errorCode: true,
          errorMessage: true,
          readyAt: true,
          createdAt: true,
        },
      },
    },
  });

  if (!doc) {
    throw new AppError(404, "NOT_FOUND", "Document not found.");
  }

  const versionCitedMap = await getCitedCountsByVersion(doc.versions.map((v) => v.id));
  const docCitedMap = await getCitedCountsByDocument([doc.id]);

  return {
    ...doc,
    citedMessageCount: docCitedMap.get(doc.id) ?? 0,
    versions: doc.versions.map((v) => ({
      ...v,
      citedMessageCount: versionCitedMap.get(v.id) ?? 0,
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
    select: { id: true, storageKey: true, mimeType: true, sizeBytes: true },
  });

  if (!version) {
    throw new AppError(404, "NOT_FOUND", "Document version not found.");
  }
  return version;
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
