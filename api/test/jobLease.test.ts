import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteAccount } from "../src/auth/auth.service.js";
import {
  claimJob,
  commitJob,
  failJob,
  findJobsToDispatch,
  JOB_LEASE,
  LeaseLostError,
  renewLease,
  requeueJob,
} from "../src/jobs/jobLease.js";
import { prisma } from "../src/lib/prisma.js";
import { resetDb, signupUser } from "./helpers.js";

const original = { ...JOB_LEASE };
let userId: string;

const createJob = (data: { runAfter?: Date } = {}) =>
  prisma.job.create({ data: { type: "KEY_DATES", userId, targetId: randomUUID(), ...data } });
const readJob = (id: string) => prisma.job.findUniqueOrThrow({ where: { id } });
const expireLease = (id: string) =>
  prisma.job.update({ where: { id }, data: { leaseUntil: new Date(Date.now() - 1_000) } });

async function claimed(id: string) {
  const job = await claimJob(id);
  if (!job) throw new Error("Expected to claim the job");
  return job;
}

describe("job lease", () => {
  beforeEach(async () => {
    await resetDb();
    userId = (await signupUser("lease@example.com")).id;
  });
  afterEach(() => void Object.assign(JOB_LEASE, original));
  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it("gives a job to exactly one of many workers and counts one attempt", async () => {
    const { id } = await createJob();
    const results = await Promise.all(Array.from({ length: 8 }, () => claimJob(id)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await readJob(id)).toMatchObject({ status: "RUNNING", attempts: 1 });
  });

  it("does not claim a job before its time, unless told to", async () => {
    const { id } = await createJob({ runAfter: new Date(Date.now() + 60_000) });
    expect(await claimJob(id)).toBeNull();
    expect(await claimJob(id, { ignoreRunAfter: true })).not.toBeNull();
  });

  it("sets an expiry in the future as seen by Postgres and by Node", async () => {
    const { id } = await createJob();
    await claimed(id);
    const left = ((await readJob(id)).leaseUntil?.getTime() ?? 0) - Date.now();
    expect(left).toBeGreaterThan(50_000);
    expect(left).toBeLessThan(70_000);
  });

  it("lets another worker take over only after the lease ended, and then refuses the first one", async () => {
    const { id } = await createJob();
    const frozen = await claimed(id);
    expect(await claimJob(id)).toBeNull();

    await expireLease(id);
    const second = await claimed(id);
    expect(second.attempts).toBe(2);

    expect(await renewLease(frozen)).toBe(false);
    await expect(
      commitJob(frozen, (tx) => tx.user.update({ where: { id: userId }, data: { email: "x@example.com" } })),
    ).rejects.toBeInstanceOf(LeaseLostError);
    await expect(failJob(frozen, "X")).rejects.toBeInstanceOf(LeaseLostError);
    await expect(requeueJob(frozen, { delayMs: 0 })).rejects.toBeInstanceOf(LeaseLostError);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).email).toBe(
      "lease@example.com",
    );
    expect(await renewLease(second)).toBe(true);
  });

  it("makes a takeover wait for a result that is being written", async () => {
    const { id } = await createJob();
    const job = await claimed(id);
    await expireLease(id);
    let takeover: ReturnType<typeof claimJob> | undefined;
    await commitJob(
      job,
      async () => {
        takeover = claimJob(id);
        await new Promise((resolve) => setTimeout(resolve, 300));
      },
      { complete: true },
    );
    expect(await takeover).toBeNull();
    expect(await readJob(id)).toMatchObject({ status: "COMPLETED", leaseToken: null });
  });

  it("writes neither the result nor the completion when the write fails", async () => {
    const { id } = await createJob();
    const job = await claimed(id);
    const failing = commitJob(
      job,
      async (tx) => {
        await tx.user.update({ where: { id: userId }, data: { email: "half@example.com" } });
        throw new Error("boom");
      },
      { complete: true },
    );
    await expect(failing).rejects.toThrow("boom");
    expect((await readJob(id)).status).toBe("RUNNING");
    expect(await prisma.user.count({ where: { email: "half@example.com" } })).toBe(0);
  });

  it("counts a normal retry, but not a wait for our own services", async () => {
    const { id } = await createJob();
    await requeueJob(await claimed(id), { delayMs: 0, ownOutage: true });
    const first = await readJob(id);
    expect(first).toMatchObject({ status: "QUEUED", attempts: 0 });
    expect(first.waitingSince).not.toBeNull();

    await requeueJob(await claimed(id), { delayMs: 0, ownOutage: true });
    expect((await readJob(id)).waitingSince).toEqual(first.waitingSince);

    await requeueJob(await claimed(id), { delayMs: 0 });
    expect(await readJob(id)).toMatchObject({ status: "QUEUED", attempts: 1, waitingSince: null });
  });

  it("finds due jobs and jobs of dead workers, and nothing else", async () => {
    const due = await createJob();
    const dead = await createJob();
    await claimed(dead.id);
    await expireLease(dead.id);
    await claimed((await createJob()).id);
    await createJob({ runAfter: new Date(Date.now() + 60_000) });
    await failJob(await claimed((await createJob()).id), "X");

    const found = await findJobsToDispatch(100);
    expect(found.map((job) => job.id).sort()).toEqual([due.id, dead.id].sort());
  });

  it("stops quietly when the owner's account is gone", async () => {
    const { id } = await createJob();
    const job = await claimed(id);
    await prisma.user.delete({ where: { id: userId } });
    expect(await renewLease(job)).toBe(false);
    await expect(commitJob(job, async () => undefined)).rejects.toBeInstanceOf(LeaseLostError);
  });

  it("lets an account be deleted while a worker is writing a result", async () => {
    const job = await claimed((await createJob()).id);
    let deleting: Promise<void> | undefined;
    const written = commitJob(job, async (tx) => {
      deleting = deleteAccount(userId, "super-secret-password");
      deleting.catch(() => undefined);
      // Long enough for the password check, so the deletion is waiting for this transaction.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      await tx.job.create({ data: { type: "KEY_DATES", userId, targetId: randomUUID() } });
    });
    await expect(written).resolves.toBeUndefined();
    await expect(deleting).resolves.toBeUndefined();
    expect(await prisma.job.count({ where: { userId } })).toBe(0);
  });
});
