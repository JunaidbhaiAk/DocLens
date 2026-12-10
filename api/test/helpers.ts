import { rm } from "node:fs/promises";
import request from "supertest";
import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { prisma } from "../src/lib/prisma.js";

export async function resetDb(): Promise<void> {
  await prisma.user.deleteMany();
  await rm(env.UPLOAD_DIR, { recursive: true, force: true });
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
