import request from "supertest";
import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { runJob } from "../src/jobs/jobRunner.js";
import { createJobInTx } from "../src/jobs/jobStore.js";
import { prisma } from "../src/lib/prisma.js";
import { ensureBucket, listStoredFiles, removeFileIfExists } from "../src/lib/storage.js";

export async function resetDb(): Promise<void> {
  // Emptying whatever bucket is configured would destroy real files.
  if (!env.S3_BUCKET.startsWith("doclens-test")) {
    throw new Error("Refusing to empty a bucket that is not a test bucket");
  }
  await prisma.user.deleteMany();
  await ensureBucket();
  for await (const { key } of listStoredFiles()) {
    await removeFileIfExists(key);
  }
}

export async function isStored(userId: string, versionId?: string): Promise<boolean> {
  const wanted = versionId ? `${userId}/${versionId}` : `${userId}/`;
  for await (const { key } of listStoredFiles()) {
    if (versionId ? key === wanted : key.startsWith(wanted)) return true;
  }
  return false;
}

export function extractCookies(setCookieHeader: string[] | string | undefined): string[] {
  if (!setCookieHeader) {
    return [];
  }
  const values = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return values
    .map((entry) => entry.split(";")[0])
    .filter((part): part is string => Boolean(part));
}

export async function signupUser(
  email = "alice@example.com",
  password = "super-secret-password",
): Promise<{ id: string; email: string; cookies: string[] }> {
  const res = await request(app)
    .post("/api/auth/signup")
    .set("Origin", env.WEB_ORIGIN)
    .send({ email, password });

  if (res.status !== 201) {
    throw new Error(`Unexpected signup status ${res.status}: ${JSON.stringify(res.body)}`);
  }

  return {
    id: (res.body as { id: string }).id,
    email: (res.body as { email: string }).email,
    cookies: extractCookies(res.headers["set-cookie"]),
  };
}

/** Runs a job now, whether or not its retry time has come. */
export async function runJobNow(jobId: string): Promise<void> {
  await runJob(jobId, { ignoreRunAfter: true });
}

/** The version's waiting PROCESS_VERSION job, created if a test made the version by hand. */
export async function queueVersionJob(versionId: string): Promise<string> {
  const { userId } = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: versionId },
    select: { userId: true },
  });
  const { job } = await prisma.$transaction((tx) =>
    createJobInTx(tx, userId, "PROCESS_VERSION", versionId),
  );
  return job.id;
}

export async function markVersionScanned(versionId: string): Promise<void> {
  await prisma.documentVersion.update({
    where: { id: versionId },
    data: { scannedAt: new Date() },
  });
}

export async function processVersion(versionId: string): Promise<void> {
  await runJobNow(await queueVersionJob(versionId));
}

/** The newest PROCESS_VERSION job of a version: attempts and waiting times live there. */
export function versionJob(versionId: string) {
  return prisma.job.findFirstOrThrow({
    where: { type: "PROCESS_VERSION", targetId: versionId },
    orderBy: { createdAt: "desc" },
  });
}

/** Stands in for earlier failed runs, so the next one is a later attempt. */
export async function setVersionAttempts(versionId: string, attempts: number): Promise<void> {
  const id = await queueVersionJob(versionId);
  await prisma.job.update({ where: { id }, data: { attempts } });
}

/** Runs, once each, the jobs that were queued for a version after it went live. */
export async function runExtras(versionId: string): Promise<void> {
  const jobs = await prisma.job.findMany({
    where: { targetId: versionId, status: "QUEUED", type: { not: "PROCESS_VERSION" } },
    select: { id: true, type: true },
  });
  const order = ["OVERVIEW", "WATCH_OUTS", "CHANGE_SUMMARY", "EMBED_BACKFILL", "KEY_DATES"];
  jobs.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  for (const job of jobs) await runJobNow(job.id);
}
