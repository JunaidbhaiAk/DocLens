import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { claimNextJobId, claimNextVersionId } from "../src/ingestion/worker.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

// `WHERE id IN (SELECT ... LIMIT 1 FOR UPDATE SKIP LOCKED)` can be re-run per row and claim them all.
// The worker starts only the first, so the others would stay claimed until the API restarts.
// Whether it happens depends on the query plan, a queue that was analyzed while empty shows it.
const ROUNDS = 6;

describe("worker claims one row at a time", () => {
  beforeEach(resetDb);

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("claims one job and leaves the rest queued", async () => {
    const user = await signupUser("claim-jobs@example.com");
    for (let round = 0; round < ROUNDS; round++) {
      await prisma.job.deleteMany();
      await prisma.$executeRaw`ANALYZE "Job"`;
      for (let i = 0; i < 2; i++) {
        await prisma.job.create({ data: { type: "KEY_DATES", userId: user.id, targetId: randomUUID() } });
      }
      const claimed = await claimNextJobId();

      const running = await prisma.job.findMany({ where: { status: "RUNNING" }, select: { id: true } });
      expect(running).toEqual([{ id: claimed }]);
    }
  });

  it("claims one version and leaves the rest queued", async () => {
    const user = await signupUser("claim-versions@example.com");
    const document = await prisma.document.create({ data: { userId: user.id, title: "Claim" } });
    for (let round = 0; round < ROUNDS; round++) {
      await prisma.documentVersion.deleteMany({ where: { userId: user.id } });
      await prisma.$executeRaw`ANALYZE "DocumentVersion"`;
      for (let versionNumber = 1; versionNumber <= 2; versionNumber++) {
        await prisma.documentVersion.create({
          data: {
            userId: user.id,
            documentId: document.id,
            versionNumber,
            storageKey: `claim-${versionNumber}`,
            mimeType: "text/plain",
            sizeBytes: 1,
            sha256: String(versionNumber),
          },
        });
      }
      const claimed = await claimNextVersionId();

      const processing = await prisma.documentVersion.findMany({
        where: { status: "PROCESSING" },
        select: { id: true },
      });
      expect(processing).toEqual([{ id: claimed }]);
    }
  });
});
