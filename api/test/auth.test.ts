import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { prisma } from "../src/lib/prisma.js";
import { extractCookies, resetDb, signupUser } from "./helpers.js";

describe("Auth API", () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("signs up a user with normalized email, hashed password, and httpOnly sid cookie", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .set("Origin", env.WEB_ORIGIN)
      .send({ email: "  Alice@Example.COM ", password: "password-12345" });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.any(String),
      email: "alice@example.com",
    });

    const setCookie = res.headers["set-cookie"];
    expect(setCookie).toBeDefined();
    const rawCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(rawCookie).toContain("sid=");
    expect(rawCookie).toContain("HttpOnly");
    expect(rawCookie).toContain("SameSite=Lax");

    const dbUser = await prisma.user.findUnique({
      where: { email: "alice@example.com" },
    });
    expect(dbUser).not.toBeNull();
    expect(dbUser?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(dbUser?.passwordHash).not.toContain("password-12345");
  });

  it("rejects short passwords and duplicate emails", async () => {
    const shortRes = await request(app)
      .post("/api/auth/signup")
      .set("Origin", env.WEB_ORIGIN)
      .send({ email: "short@example.com", password: "short" });
    expect(shortRes.status).toBe(400);
    expect(shortRes.body.error.code).toBe("VALIDATION_ERROR");

    await signupUser("dup@example.com", "password-12345");
    const dupRes = await request(app)
      .post("/api/auth/signup")
      .set("Origin", env.WEB_ORIGIN)
      .send({ email: "DUP@example.com", password: "password-12345" });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe("EMAIL_EXISTS");
  });

  it("logs in with valid credentials and rejects wrong password with generic message", async () => {
    await signupUser("bob@example.com", "correct-password-123");

    const wrongRes = await request(app)
      .post("/api/auth/login")
      .set("Origin", env.WEB_ORIGIN)
      .send({ email: "bob@example.com", password: "wrong-password" });
    expect(wrongRes.status).toBe(401);
    expect(wrongRes.body).toEqual({
      error: {
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password.",
      },
    });

    const unknownRes = await request(app)
      .post("/api/auth/login")
      .set("Origin", env.WEB_ORIGIN)
      .send({ email: "nobody@example.com", password: "wrong-password" });
    expect(unknownRes.status).toBe(401);
    expect(unknownRes.body).toEqual({
      error: {
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password.",
      },
    });

    const okRes = await request(app)
      .post("/api/auth/login")
      .set("Origin", env.WEB_ORIGIN)
      .send({ email: "  BOB@example.com ", password: "correct-password-123" });
    expect(okRes.status).toBe(200);
    expect(okRes.body.email).toBe("bob@example.com");
    expect(extractCookies(okRes.headers["set-cookie"]).length).toBeGreaterThan(0);
  });

  it("rejects protected routes without a valid cookie and supports /auth/me + logout", async () => {
    const unauthRes = await request(app).get("/api/auth/me");
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.body.error.code).toBe("UNAUTHORIZED");

    const { cookies, id, email } = await signupUser("carol@example.com", "password-12345");

    const meRes = await request(app).get("/api/auth/me").set("Cookie", cookies);
    expect(meRes.status).toBe(200);
    expect(meRes.body).toEqual({ id, email });

    const logoutRes = await request(app)
      .post("/api/auth/logout")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", cookies);
    expect(logoutRes.status).toBe(204);

    const afterLogoutRes = await request(app).get("/api/auth/me").set("Cookie", cookies);
    expect(afterLogoutRes.status).toBe(401);
  });

  it("blocks mutating requests with mismatched Origin header", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Origin", "https://evil.example")
      .send({ email: "alice@example.com", password: "password-12345" });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("INVALID_ORIGIN");
  });

  it("deletes account after password verification", async () => {
    const { cookies, id } = await signupUser("dave@example.com", "password-12345");

    const badPassRes = await request(app)
      .delete("/api/auth/account")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", cookies)
      .send({ password: "wrong-password" });
    expect(badPassRes.status).toBe(401);

    const okRes = await request(app)
      .delete("/api/auth/account")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", cookies)
      .send({ password: "password-12345" });
    expect(okRes.status).toBe(204);

    const userRow = await prisma.user.findUnique({ where: { id } });
    expect(userRow).toBeNull();

    const meRes = await request(app).get("/api/auth/me").set("Cookie", cookies);
    expect(meRes.status).toBe(401);
  });
});
