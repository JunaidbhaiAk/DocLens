import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { claimJob } from "../src/jobs/jobLease.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

// A claim that touched more rows than the one asked for would leave them RUNNING with no worker
// until their leases ended. Query plans differ on a table analyzed while small, hence the rounds.
const ROUNDS = 6;

describe("worker claims one row at a time", () => {
  beforeEach(resetDb);

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("claims the job it was given and leaves the rest queued", async () => {
    const user = await signupUser("claim-jobs@example.com");
    for (let round = 0; round < ROUNDS; round++) {
      await prisma.job.deleteMany();
      await prisma.$executeRaw`ANALYZE "Job"`;
      const data = () => ({ type: "KEY_DATES" as const, userId: user.id, targetId: randomUUID() });
      await prisma.job.create({ data: data() });
      const { id } = await prisma.job.create({ data: data() });

      expect((await claimJob(id))?.id).toBe(id);

      const running = await prisma.job.findMany({ where: { status: "RUNNING" }, select: { id: true } });
      expect(running).toEqual([{ id }]);
    }
  });
});
