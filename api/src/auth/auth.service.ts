import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import argon2 from "argon2";
import { env } from "../env.js";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { hashSessionToken } from "../middleware/requireAuth.js";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRmb3J0aW1pbmc$1234567890123456789012345678901234567890123";

export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthResult {
  user: AuthUser;
  token: string;
  expiresAt: Date;
}

function createSessionToken(): { token: string; tokenHash: string; expiresAt: Date } {
  const token = randomBytes(32).toString("hex");
  return {
    token,
    tokenHash: hashSessionToken(token),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  };
}

export async function signup(email: string, password: string): Promise<AuthResult> {
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const { token, tokenHash, expiresAt } = createSessionToken();

  try {
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: { email, passwordHash },
        select: { id: true, email: true },
      });

      await tx.session.create({
        data: {
          userId: created.id,
          tokenHash,
          expiresAt,
        },
      });

      return created;
    });

    return { user, token, expiresAt };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new AppError(409, "EMAIL_EXISTS", "An account with this email already exists.");
    }
    throw err;
  }
}

export async function login(email: string, password: string): Promise<AuthResult> {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, passwordHash: true },
  });

  if (!user) {
    await argon2.verify(DUMMY_PASSWORD_HASH, password).catch(() => false);
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  const valid = await argon2.verify(user.passwordHash, password);
  if (!valid) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  const { token, tokenHash, expiresAt } = createSessionToken();
  await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash,
      expiresAt,
    },
  });

  return {
    user: { id: user.id, email: user.email },
    token,
    expiresAt,
  };
}

export async function logout(userId: string, tokenHash: string): Promise<void> {
  await prisma.session.deleteMany({
    where: { userId, tokenHash },
  });
}

export async function getMe(userId: string): Promise<AuthUser> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true },
  });

  if (!user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
  }

  return user;
}

export async function deleteAccount(userId: string, password: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, passwordHash: true },
  });

  if (!user) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
  }

  const valid = await argon2.verify(user.passwordHash, password);
  if (!valid) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Incorrect password.");
  }

  await prisma.user.delete({
    where: { id: userId },
  });

  const userUploadDir = join(env.UPLOAD_DIR, userId);
  try {
    await rm(userUploadDir, { recursive: true, force: true });
  } catch (err) {
    const errName = err instanceof Error ? err.name : "UnknownError";
    logger.warn({ userId, errName }, "Failed to remove user upload directory");
  }
}
