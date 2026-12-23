import { PDFDocument } from "pdf-lib";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ai = vi.hoisted(() => ({
  embed: vi.fn(),
  overview: vi.fn(),
  transcribe: vi.fn(),
  /** Runs before the transaction that completes a job: the moment just before the swap. */
  beforeComplete: vi.fn(async () => undefined),
}));

vi.mock("../src/lib/embeddings.js", () => ({ embedDocuments: ai.embed, embedQuery: vi.fn() }));
vi.mock("../src/lib/llm.js", () => ({
  generateOverview: ai.overview,
  transcribePage: ai.transcribe,
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  extractKeyDates: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));
vi.mock("../src/jobs/jobLease.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/jobs/jobLease.js")>();
  const commitJob: typeof actual.commitJob = async (job, write, options) => {
    if (options?.complete) await ai.beforeComplete();
    return actual.commitJob(job, write, options);
  };
  return { ...actual, commitJob, renewLease: vi.fn(actual.renewLease) };
});
vi.mock("../src/lib/storage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/storage.js")>();
  return { ...actual, readStoredFile: vi.fn(actual.readStoredFile) };
});

import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { claimJob, JOB_LEASE, renewLease } from "../src/jobs/jobLease.js";
import { runJob } from "../src/jobs/jobRunner.js";
import { AppError } from "../src/lib/errors.js";
import { prisma } from "../src/lib/prisma.js";
import { readStoredFile } from "../src/lib/storage.js";
import { resetDb, runJobNow, signupUser, versionJob } from "./helpers.js";

type User = Awaited<ReturnType<typeof signupUser>>;

const originalLease = { ...JOB_LEASE };
const vectors = async (texts: string[]) => ({
  primary: texts.map(() => [1, ...new Array<number>(1535).fill(0)]),
  alt: texts.map(() => [1, ...new Array<number>(2047).fill(0)]),
});
const overview = async () => ({
  summary: "Notice period.",
  keyTopics: ["Notice"],
  suggestedQuestions: ["How long is the notice period?"],
});
const transcribe = async () => ({ text: "The notice period is 30 days.", provider: "gemini" });
const STAGES = ["parsing", "embedding", "swapping"] as const;
type Stage = (typeof STAGES)[number];

async function upload(user: User, stage: Stage = "embedding", documentId?: string) {
  let file = Buffer.from("The notice period is 30 days.", "utf8");
  let name = "policy.md";
  if (stage === "parsing") {
    // A page without text is read by the model, so the AI call happens while parsing.
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    file = Buffer.from(await pdf.save());
    name = "scan.pdf";
  }
  const res = await request(app)
    .post(documentId ? `/api/documents/${documentId}/versions` : "/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", user.cookies)
    .attach("file", file, name);
  expect(res.status).toBe(201);
  const versionId = res.body.latestVersion.id as string;
  return { documentId: res.body.id as string, versionId, jobId: (await versionJob(versionId)).id };
}

/** Holds the next call made at this stage until released. */
function freezeAt(stage: Stage | "overview") {
  let enter = () => {};
  let release = () => {};
  let fail: (err: Error) => void = () => {};
  const entered = new Promise<void>((resolve) => (enter = resolve));
  const gate = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  const [mock, real] = {
    parsing: [ai.transcribe, transcribe],
    embedding: [ai.embed, vectors],
    overview: [ai.overview, overview],
    swapping: [ai.beforeComplete, async () => undefined],
  }[stage] as [ReturnType<typeof vi.fn>, (...args: never[]) => Promise<unknown>];
  mock.mockImplementationOnce(async (...args: never[]) => {
    enter();
    await gate;
    return real(...args);
  });
  return { entered, release, fail };
}

const expireLease = (id: string) =>
  prisma.job.update({ where: { id }, data: { leaseUntil: new Date(Date.now() - 1_000) } });

async function snapshot(versionId: string) {
  return {
    chunks: await prisma.chunk.findMany({ where: { versionId }, select: { id: true }, orderBy: { id: "asc" } }),
    version: await prisma.documentVersion.findUnique({ where: { id: versionId } }),
    jobs: await prisma.job.findMany({ where: { targetId: versionId }, orderBy: { id: "asc" } }),
  };
}

async function expectFinishedOnce(versionId: string, alsoQueued: string[] = []) {
  const { chunks, version, jobs } = await snapshot(versionId);
  expect(version?.status).toBe("READY");
  expect(chunks).toHaveLength(1);
  const queued = ["OVERVIEW", "WATCH_OUTS", "KEY_DATES", ...alsoQueued];
  expect(jobs.map((job) => [job.type, job.status]).sort()).toEqual(
    [...queued.map((type) => [type, "QUEUED"]), ["PROCESS_VERSION", "COMPLETED"]].sort(),
  );
}

describe("job runner", () => {
  let user: User;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    // These two keep their real behavior underneath: a test that replaced it must not leak.
    vi.mocked(readStoredFile).mockReset();
    vi.mocked(renewLease).mockReset();
    ai.embed.mockReset().mockImplementation(vectors);
    ai.overview.mockReset().mockImplementation(overview);
    ai.transcribe.mockReset().mockImplementation(transcribe);
    ai.beforeComplete.mockReset().mockImplementation(async () => undefined);
    user = await signupUser("runner@example.com");
  });

  afterEach(() => void Object.assign(JOB_LEASE, originalLease));

  afterAll(async () => {
    await resetDb();
    await prisma.$disconnect();
  });

  it.each(STAGES)("a worker frozen while %s changes nothing after another took over", async (stage) => {
    const { versionId, jobId } = await upload(user, stage);
    const freeze = freezeAt(stage);
    const first = runJob(jobId);
    await freeze.entered;

    await expireLease(jobId);
    await runJob(jobId);
    await expectFinishedOnce(versionId);
    const after = await snapshot(versionId);

    freeze.release();
    await first;
    expect(await snapshot(versionId)).toEqual(after);
  });

  it.each(["parsing", "embedding"] as const)(
    "a frozen worker whose %s then fails leaves the new chunks alone",
    async (stage) => {
      const { versionId, jobId } = await upload(user, stage);
      const freeze = freezeAt(stage);
      const first = runJob(jobId);
      await freeze.entered;
      await expireLease(jobId);
      await runJob(jobId);
      const after = await snapshot(versionId);

      freeze.fail(new Error("Schema mismatch"));
      await first;
      expect(await snapshot(versionId)).toEqual(after);
      await expectFinishedOnce(versionId);
    },
  );

  it("a takeover while a new version is swapped in writes one summary and keeps one version live", async () => {
    const v1 = await upload(user);
    await runJob(v1.jobId);
    await prisma.job.deleteMany({ where: { type: "KEY_DATES" } });
    const res = await request(app)
      .post(`/api/documents/${v1.documentId}/versions`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .attach("file", Buffer.from("The notice period is 60 days.", "utf8"), "policy-v2.md");
    const v2Id = res.body.latestVersion.id as string;
    const { id } = await versionJob(v2Id);
    const freeze = freezeAt("swapping");
    const first = runJob(id);
    await freeze.entered;
    await expireLease(id);
    await runJob(id);
    freeze.release();
    await first;

    await expectFinishedOnce(v2Id, ["CHANGE_SUMMARY"]);
    expect(await prisma.chunk.count({ where: { versionId: v1.versionId } })).toBe(0);
    expect(await prisma.versionChangeSummary.count({ where: { toVersionId: v2Id } })).toBe(1);
  });

  it.each(STAGES)("a document deleted while %s ends quietly and leaves nothing", async (stage) => {
    const { documentId, jobId } = await upload(user, stage);
    const freeze = freezeAt(stage);
    const run = runJob(jobId);
    await freeze.entered;
    await request(app)
      .delete(`/api/documents/${documentId}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .expect(204);
    freeze.release();
    await run;

    expect(await prisma.chunk.count()).toBe(0);
    expect(await prisma.documentVersion.count()).toBe(0);
    const jobs = await prisma.job.findMany();
    expect(jobs.map((job) => [job.type, job.status])).toEqual([["PROCESS_VERSION", "COMPLETED"]]);
  });

  async function liveVersionWithOverviewJob() {
    const uploaded = await upload(user);
    await runJob(uploaded.jobId);
    const { id } = await prisma.job.findFirstOrThrow({
      where: { type: "OVERVIEW", targetId: uploaded.versionId },
    });
    return { ...uploaded, overviewJobId: id };
  }

  it("an overview worker frozen past its lease changes nothing after another took over", async () => {
    const { versionId, overviewJobId } = await liveVersionWithOverviewJob();
    const freeze = freezeAt("overview");
    const first = runJob(overviewJobId);
    await freeze.entered;
    await expireLease(overviewJobId);
    await runJob(overviewJobId);
    const after = await snapshot(versionId);
    expect(after.version?.overview).not.toBeNull();

    freeze.release();
    await first;
    expect(await snapshot(versionId)).toEqual(after);
  });

  it("a document deleted while its overview is being written ends quietly", async () => {
    const { documentId, overviewJobId } = await liveVersionWithOverviewJob();
    const freeze = freezeAt("overview");
    const run = runJob(overviewJobId);
    await freeze.entered;
    await request(app)
      .delete(`/api/documents/${documentId}`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", user.cookies)
      .expect(204);
    freeze.release();
    await run;

    expect(await prisma.documentVersion.count()).toBe(0);
    expect(await prisma.parsedText.count()).toBe(0);
    const job = await prisma.job.findUniqueOrThrow({ where: { id: overviewJobId } });
    expect(job.status).toBe("COMPLETED");
  });

  it("fails a job as INTERRUPTED after three dead workers, without running it again", async () => {
    const { versionId, jobId } = await upload(user);
    for (let death = 1; death <= 3; death++) {
      expect((await claimJob(jobId))?.attempts).toBe(death);
      await expireLease(jobId);
    }
    await runJob(jobId);

    expect(ai.embed).not.toHaveBeenCalled();
    expect(await versionJob(versionId)).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
  });

  it("waits out a storage outage without using attempts, for a day at most", async () => {
    const { versionId, jobId } = await upload(user);
    const outage = new AppError(503, "STORAGE_UNAVAILABLE", "down");
    vi.mocked(readStoredFile).mockRejectedValue(outage);
    const delayOfNextRun = async (waitingMs: number | null) => {
      if (waitingMs !== null) {
        const waitingSince = new Date(Date.now() - waitingMs);
        await prisma.job.update({ where: { id: jobId }, data: { waitingSince } });
      }
      const before = Date.now();
      await runJobNow(jobId);
      const job = await versionJob(versionId);
      expect(job).toMatchObject({ status: "QUEUED", attempts: 0 });
      return Math.round(((job.runAfter?.getTime() ?? 0) - before) / 10_000) * 10_000;
    };

    expect(await delayOfNextRun(null)).toBe(60_000);
    expect((await versionJob(versionId)).waitingSince).not.toBeNull();
    expect(await delayOfNextRun(60_000)).toBe(120_000);
    expect(await delayOfNextRun(180_000)).toBe(300_000);
    expect(await delayOfNextRun(23 * 3_600_000)).toBe(300_000);
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: "QUEUED", stage: null, errorCode: null });
    expect(version.runAfter).not.toBeNull();

    await prisma.job.update({
      where: { id: jobId },
      data: { waitingSince: new Date(Date.now() - 25 * 3_600_000) },
    });
    await runJobNow(jobId);
    expect(await versionJob(versionId)).toMatchObject({ status: "FAILED" });
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).status).toBe("FAILED");
  });

  it("renews its lease while a step outlasts it, even after a renewal that could not reach Postgres", async () => {
    Object.assign(JOB_LEASE, { ms: 600, renewEveryMs: 100 });
    const { versionId, jobId } = await upload(user);
    vi.mocked(renewLease).mockRejectedValueOnce(new Error("Postgres blinked"));
    const freeze = freezeAt("embedding");
    const run = runJob(jobId);
    await freeze.entered;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(await claimJob(jobId)).toBeNull();
    freeze.release();
    await run;

    await expectFinishedOnce(versionId);
    const calls = vi.mocked(renewLease).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(vi.mocked(renewLease).mock.calls).toHaveLength(calls);
  });

  it.each(["a lost lease", "an aborted signal"])("stops without settling after %s", async (reason) => {
    Object.assign(JOB_LEASE, { renewEveryMs: 50 });
    const { versionId, jobId } = await upload(user);
    const controller = new AbortController();
    const freeze = freezeAt("embedding");
    const run = runJob(jobId, { signal: controller.signal });
    await freeze.entered;
    if (reason === "a lost lease") {
      vi.mocked(renewLease).mockResolvedValueOnce(false);
      await new Promise((resolve) => setTimeout(resolve, 200));
    } else {
      controller.abort();
    }
    freeze.release();
    await run;

    expect(await prisma.chunk.count()).toBe(0);
    expect(await versionJob(versionId)).toMatchObject({ status: "RUNNING", errorCode: null });
  });

  it("does not make a version live if its follow-up jobs cannot be written with it", async () => {
    const { versionId, jobId } = await upload(user);
    await prisma.$executeRaw`ALTER TABLE "Job" ADD CONSTRAINT "no_key_dates" CHECK ("type" <> 'KEY_DATES')`;
    try {
      await runJob(jobId);
    } finally {
      await prisma.$executeRaw`ALTER TABLE "Job" DROP CONSTRAINT "no_key_dates"`;
    }
    const version = await prisma.documentVersion.findUniqueOrThrow({
      where: { id: versionId },
      include: { currentFor: true },
    });
    expect(version.status).not.toBe("READY");
    expect(version.currentFor).toBeNull();
    expect((await versionJob(versionId)).status).not.toBe("COMPLETED");
  });
});
