import { prisma } from "../lib/prisma.js";
import { getLiveTextsByVersionIds } from "./retrieval.js";

export interface OutdatedInfoDto {
  strength: "changed" | "unchanged";
  oldVersionNumber: number;
  newVersionNumber: number;
  outdatedDocTitles: string[];
  totalCitedDocs: number;
  reaskedVersionNumber: number | null;
  reaskMessageId: string | null;
}

export interface OutdatedCitationInput {
  documentId: string | null;
  versionId: string | null;
  documentTitle: string | null;
  versionNumber: number | null;
  quote: string | null;
  supportingText: string | null;
  sourceDeleted: boolean;
  document: {
    id: string;
    title: string;
    currentVersionId: string | null;
    currentVersion: { versionNumber: number } | null;
  } | null;
}

export interface OutdatedMessageInput {
  id: string;
  role: "USER" | "ASSISTANT";
  status: "COMPLETE" | "NOT_FOUND" | "REDACTED" | "ERROR";
  citations: OutdatedCitationInput[];
  reaskedReplies: Array<{
    id: string;
    status: "COMPLETE" | "NOT_FOUND" | "REDACTED" | "ERROR";
    citations: Array<{ versionNumber: number | null }>;
  }>;
}

function normalizePassage(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function isPassageUnchangedInLiveText(
  supportingText: string | null,
  quote: string | null,
  liveCorpus: string,
): boolean {
  const normLive = normalizePassage(liveCorpus);
  if (!normLive) return false;

  const target = supportingText?.trim() ? supportingText : quote;
  if (!target?.trim()) return false;

  const nonSepLines = target
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^\|?[\s:-]+\|[\s|:-]*$/.test(line));

  if (nonSepLines.length > 1) {
    return nonSepLines.every((line) => normLive.includes(normalizePassage(line)));
  }

  return normLive.includes(normalizePassage(target));
}

export function collectOutdatedCitations(citations: OutdatedCitationInput[]) {
  return citations.filter(
    (c) =>
      !c.sourceDeleted &&
      c.documentId !== null &&
      c.versionId !== null &&
      c.document !== null &&
      c.document.currentVersionId !== null &&
      c.document.currentVersionId !== c.versionId,
  );
}

export async function buildOutdatedInfoByMessageId(
  userId: string,
  messages: OutdatedMessageInput[],
): Promise<Map<string, OutdatedInfoDto | null>> {
  const result = new Map<string, OutdatedInfoDto | null>();
  const neededVersionIds: string[] = [];

  for (const msg of messages) {
    if (msg.role !== "ASSISTANT" || msg.status !== "COMPLETE") {
      result.set(msg.id, null);
      continue;
    }
    for (const cit of collectOutdatedCitations(msg.citations)) {
      if (cit.document?.currentVersionId) {
        neededVersionIds.push(cit.document.currentVersionId);
      }
    }
  }

  const liveTexts = await getLiveTextsByVersionIds(userId, neededVersionIds);

  for (const msg of messages) {
    if (msg.role !== "ASSISTANT" || msg.status !== "COMPLETE") continue;

    const outdated = collectOutdatedCitations(msg.citations);
    if (outdated.length === 0) {
      result.set(msg.id, null);
      continue;
    }

    let hasChangedPassage = false;
    let oldVer = outdated[0]?.versionNumber ?? 1;
    let newVer = outdated[0]?.document?.currentVersion?.versionNumber ?? oldVer + 1;
    const outdatedTitleSet = new Set<string>();

    for (const cit of outdated) {
      const title = cit.document?.title ?? cit.documentTitle;
      if (title) outdatedTitleSet.add(title);
      if (cit.versionNumber !== null && cit.versionNumber < oldVer) {
        oldVer = cit.versionNumber;
      }
      const curVer = cit.document?.currentVersion?.versionNumber;
      if (curVer !== undefined && curVer > newVer) {
        newVer = curVer;
      }

      const liveText = cit.document?.currentVersionId
        ? (liveTexts.get(cit.document.currentVersionId) ?? "")
        : "";
      if (!isPassageUnchangedInLiveText(cit.supportingText, cit.quote, liveText)) {
        hasChangedPassage = true;
      }
    }

    const totalCitedDocs = new Set(
      msg.citations.map((c) => c.documentId ?? c.documentTitle ?? "").filter(Boolean),
    ).size;

    const validReask = [...msg.reaskedReplies]
      .reverse()
      .find((r) => r.status === "COMPLETE" || r.status === "NOT_FOUND");

    const reaskedVerNums = validReask?.citations
      .map((c) => c.versionNumber)
      .filter((v): v is number => v !== null) ?? [];

    result.set(msg.id, {
      strength: hasChangedPassage ? "changed" : "unchanged",
      oldVersionNumber: oldVer,
      newVersionNumber: newVer,
      outdatedDocTitles: Array.from(outdatedTitleSet),
      totalCitedDocs,
      reaskedVersionNumber: validReask
        ? (reaskedVerNums.length > 0 ? Math.max(...reaskedVerNums) : newVer)
        : null,
      reaskMessageId: validReask?.id ?? null,
    });
  }

  return result;
}

export async function getOutdatedConversationIds(
  userId: string,
  conversationIds: string[],
): Promise<Set<string>> {
  const outdatedConvs = new Set<string>();
  if (conversationIds.length === 0) {
    return outdatedConvs;
  }

  const candidateMessages = await prisma.message.findMany({
    where: {
      userId,
      conversationId: { in: conversationIds },
      role: "ASSISTANT",
      status: "COMPLETE",
      citations: {
        some: {
          sourceDeleted: false,
          documentId: { not: null },
          versionId: { not: null },
        },
      },
    },
    select: {
      id: true,
      conversationId: true,
      role: true,
      status: true,
      reaskedReplies: {
        select: {
          id: true,
          status: true,
          citations: { select: { versionNumber: true } },
        },
      },
      citations: {
        select: {
          documentId: true,
          versionId: true,
          documentTitle: true,
          versionNumber: true,
          quote: true,
          supportingText: true,
          sourceDeleted: true,
          document: {
            select: {
              id: true,
              title: true,
              currentVersionId: true,
              currentVersion: { select: { versionNumber: true } },
            },
          },
        },
      },
    },
  });

  const infoMap = await buildOutdatedInfoByMessageId(userId, candidateMessages);
  for (const msg of candidateMessages) {
    const info = infoMap.get(msg.id);
    if (info && info.strength === "changed" && info.reaskMessageId === null) {
      outdatedConvs.add(msg.conversationId);
    }
  }

  return outdatedConvs;
}
