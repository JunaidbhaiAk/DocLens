import request from "supertest";
import { app } from "../src/app.js";
import { env } from "../src/env.js";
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
