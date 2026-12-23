import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { resolve } from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { env } from "../src/env.js";
import { prisma } from "../src/lib/prisma.js";
import { closeValkey, connectValkey, createValkeyClient, valkey } from "../src/lib/valkey.js";
import { createRateLimiters, RATE_LIMIT_CONFIG } from "../src/middleware/rateLimits.js";

async function getClosedPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate port")));
        return;
      }
      const { port } = addr;
      server.close(() => resolvePort(port));
    });
    server.on("error", reject);
  });
}

async function deletePrefix(client: typeof valkey, pattern: string): Promise<void> {
  let cursor = "0";
  do {
    const [nextCursor, keys] = await client.scan(cursor, "MATCH", pattern, "COUNT", 100);
    cursor = nextCursor;
    if (keys.length > 0) {
      await client.del(...keys);
    }
  } while (cursor !== "0");
}

function createTcpProxy(targetHost: string, targetPort: number) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((downstream) => {
    const upstream = net.createConnection({ host: targetHost, port: targetPort });
    sockets.add(downstream);
    sockets.add(upstream);
    const cleanup = () => {
      sockets.delete(downstream);
      sockets.delete(upstream);
      downstream.destroy();
      upstream.destroy();
    };
    downstream.on("error", cleanup);
    upstream.on("error", cleanup);
    downstream.on("close", cleanup);
    upstream.on("close", cleanup);
    downstream.pipe(upstream);
    upstream.pipe(downstream);
  });

  return {
    async start(): Promise<number> {
      return new Promise((resolvePort, reject) => {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          if (!addr || typeof addr === "string") {
            reject(new Error("Failed to bind proxy"));
            return;
          }
          resolvePort(addr.port);
        });
        server.on("error", reject);
      });
    },
    async stop(): Promise<void> {
      for (const s of sockets) {
        s.destroy();
      }
      sockets.clear();
      await new Promise<void>((res) => server.close(() => res()));
    },
    async restart(port: number): Promise<void> {
      await new Promise<void>((resolveListen, reject) => {
        server.listen(port, "127.0.0.1", () => resolveListen());
        server.once("error", reject);
      });
    },
  };
}

function makeTestApp(client: typeof valkey, prefixNamespace: string) {
  const limiters = createRateLimiters(client, prefixNamespace);
  const testApp = express();
  testApp.set("trust proxy", 1);
  testApp.use(express.json());
  testApp.post("/auth", limiters.authRateLimit, (_req, res) => res.json({ ok: true }));
  testApp.post(
    "/upload",
    (req, _res, next) => {
      req.userId = "user-1";
      next();
    },
    limiters.uploadRateLimit,
    (_req, res) => res.json({ ok: true }),
  );
  testApp.post(
    "/ask",
    (req, _res, next) => {
      req.userId = "user-1";
      next();
    },
    limiters.askRateLimit,
    (_req, res) => res.json({ ok: true }),
  );
  testApp.post(
    "/scan",
    (req, _res, next) => {
      req.userId = "user-1";
      next();
    },
    limiters.scanRateLimit,
    (_req, res) => res.json({ ok: true }),
  );
  return testApp;
}

describe("Shared Valkey rate limits and visitor IP handling", () => {
  const extraClients: Array<typeof valkey> = [];
  const nsList: string[] = [];

  beforeEach(() => {
    RATE_LIMIT_CONFIG.skipInTests = false;
  });

  afterEach(async () => {
    RATE_LIMIT_CONFIG.skipInTests = true;
    await connectValkey(valkey);
    for (const ns of nsList.splice(0)) {
      await deletePrefix(valkey, `doclens:${ns}:*`);
    }
    await deletePrefix(valkey, "doclens:rl:*");
  });

  afterAll(async () => {
    RATE_LIMIT_CONFIG.skipInTests = true;
    for (const client of extraClients) {
      await closeValkey(client);
    }
    await closeValkey(valkey);
    await prisma.$disconnect();
  });

  it("shares one auth limit across two separate app instances and stores no emails in keys", async () => {
    const ns = `rl-shared-${randomUUID().slice(0, 8)}`;
    nsList.push(ns);
    const clientA = createValkeyClient(env.REDIS_URL);
    const clientB = createValkeyClient(env.REDIS_URL);
    extraClients.push(clientA, clientB);
    await Promise.all([connectValkey(clientA), connectValkey(clientB)]);

    const appA = makeTestApp(clientA, ns);
    const appB = makeTestApp(clientB, ns);
    const email = "secret-visitor@example.com";

    for (let i = 0; i < 5; i++) {
      const resA = await request(appA)
        .post("/auth")
        .set("X-Forwarded-For", "198.51.100.10")
        .send({ email, password: "wrong" });
      expect(resA.status).toBe(200);
      expect(resA.headers["ratelimit"]).toBeDefined();
      expect(resA.headers["x-ratelimit-limit"]).toBeUndefined();

      const resB = await request(appB)
        .post("/auth")
        .set("X-Forwarded-For", "198.51.100.10")
        .send({ email, password: "wrong" });
      expect(resB.status).toBe(200);
    }

    const blocked = await request(appB)
      .post("/auth")
      .set("X-Forwarded-For", "198.51.100.10")
      .send({ email, password: "wrong" });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({
      error: {
        code: "RATE_LIMITED",
        message: "Too many authentication attempts. Please try again in a minute.",
      },
    });
    expect(blocked.headers["ratelimit"]).toBeDefined();

    const keys = await clientA.keys(`doclens:${ns}:*`);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key.startsWith(`doclens:${ns}:auth:`)).toBe(true);
      expect(key).not.toContain(email);
    }
  });

  it("keeps distinct prefixes, counts, and messages for upload, ask, and scan limiters", async () => {
    const ns = `rl-all-${randomUUID().slice(0, 8)}`;
    nsList.push(ns);
    const client = createValkeyClient(env.REDIS_URL);
    extraClients.push(client);
    await connectValkey(client);
    const testApp = makeTestApp(client, ns);

    for (let i = 0; i < 5; i++) {
      expect((await request(testApp).post("/scan")).status).toBe(200);
    }
    const scanBlocked = await request(testApp).post("/scan");
    expect(scanBlocked.status).toBe(429);
    expect(scanBlocked.body.error.message).toBe(
      "Scan limit reached. Please wait a minute and try again.",
    );

    for (let i = 0; i < 20; i++) {
      expect((await request(testApp).post("/upload")).status).toBe(200);
    }
    const uploadBlocked = await request(testApp).post("/upload");
    expect(uploadBlocked.status).toBe(429);
    expect(uploadBlocked.body.error.message).toBe(
      "Upload rate limit reached. Please wait a minute and try again.",
    );

    for (let i = 0; i < 30; i++) {
      expect((await request(testApp).post("/ask")).status).toBe(200);
    }
    const askBlocked = await request(testApp).post("/ask");
    expect(askBlocked.status).toBe(429);
    expect(askBlocked.body.error.message).toBe(
      "Question rate limit reached. Please wait a minute and try again.",
    );

    const keys = await client.keys(`doclens:${ns}:*`);
    expect(keys).toContain(`doclens:${ns}:scan:user-1`);
    expect(keys).toContain(`doclens:${ns}:upload:user-1`);
    expect(keys).toContain(`doclens:${ns}:ask:user-1`);
  });

  it("reloads scripts after SCRIPT FLUSH without failing or losing shared counts", async () => {
    const ns = `rl-noscript-${randomUUID().slice(0, 8)}`;
    nsList.push(ns);
    const clientA = createValkeyClient(env.REDIS_URL);
    const clientB = createValkeyClient(env.REDIS_URL);
    extraClients.push(clientA, clientB);
    await Promise.all([connectValkey(clientA), connectValkey(clientB)]);

    const appA = makeTestApp(clientA, ns);
    const appB = makeTestApp(clientB, ns);

    for (let i = 0; i < 5; i++) {
      expect((await request(appA).post("/auth").set("X-Forwarded-For", "198.51.100.77")).status).toBe(200);
    }
    await clientA.script("FLUSH");
    for (let i = 0; i < 5; i++) {
      expect((await request(appB).post("/auth").set("X-Forwarded-For", "198.51.100.77")).status).toBe(200);
    }
    const blocked = await request(appA).post("/auth").set("X-Forwarded-For", "198.51.100.77");
    expect(blocked.status).toBe(429);
  });

  it("falls back to memory quickly when Valkey is unreachable at boot and emits no unhandled rejections", async () => {
    const closedPort = await getClosedPort();
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);

    const brokenClient = createValkeyClient(`redis://127.0.0.1:${closedPort}`);
    extraClients.push(brokenClient);
    const brokenApp = makeTestApp(brokenClient, `rl-broken-${randomUUID().slice(0, 8)}`);

    try {
      const start = Date.now();
      for (let i = 0; i < 10; i++) {
        const res = await request(brokenApp).post("/auth").set("X-Forwarded-For", "203.0.113.42");
        expect(res.status).toBe(200);
      }
      const blocked = await request(brokenApp).post("/auth").set("X-Forwarded-For", "203.0.113.42");
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      // Separate IP is not locked out.
      const other = await request(brokenApp).post("/auth").set("X-Forwarded-For", "203.0.113.43");
      expect(other.status).toBe(200);
      expect(Date.now() - start).toBeLessThan(3_000);
      expect(rejections).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("falls back to memory during a Valkey outage and returns to Valkey once reachable again", async () => {
    const redisUrl = new URL(env.REDIS_URL);
    const dbIndex = redisUrl.pathname.slice(1) || "0";
    const proxy = createTcpProxy(redisUrl.hostname, Number(redisUrl.port || "6379"));
    const proxyPort = await proxy.start();
    const ns = `rl-recover-${randomUUID().slice(0, 8)}`;
    nsList.push(ns);

    const clientThroughProxy = createValkeyClient(`redis://127.0.0.1:${proxyPort}/${dbIndex}`);
    const directClient = createValkeyClient(env.REDIS_URL);
    extraClients.push(clientThroughProxy, directClient);
    await Promise.all([connectValkey(clientThroughProxy), connectValkey(directClient)]);

    const appViaProxy = makeTestApp(clientThroughProxy, ns);
    const appDirect = makeTestApp(directClient, ns);

    try {
      // Phase 1: healthy — shared with appDirect (2 hits).
      for (let i = 0; i < 2; i++) {
        expect((await request(appViaProxy).post("/auth").set("X-Forwarded-For", "198.51.100.55")).status).toBe(200);
      }

      // Phase 2: outage — falls back to memory (never 500, still limits).
      await proxy.stop();
      const outageRes = await request(appViaProxy).post("/auth").set("X-Forwarded-For", "198.51.100.55");
      expect(outageRes.status).toBe(200);

      // Phase 3: recovered — reconnects and shares Valkey count again (8 more hits from appDirect -> 10 total).
      await proxy.restart(proxyPort);
      await new Promise<void>((resolveReady, rejectReady) => {
        if (clientThroughProxy.status === "ready") {
          resolveReady();
          return;
        }
        const timer = setTimeout(() => rejectReady(new Error("Valkey proxy reconnect timed out")), 5_000);
        clientThroughProxy.once("ready", () => {
          clearTimeout(timer);
          resolveReady();
        });
      });

      for (let i = 0; i < 8; i++) {
        expect((await request(appDirect).post("/auth").set("X-Forwarded-For", "198.51.100.55")).status).toBe(200);
      }
      const blocked = await request(appViaProxy).post("/auth").set("X-Forwarded-For", "198.51.100.55");
      expect(blocked.status).toBe(429);
    } finally {
      await proxy.stop().catch(() => undefined);
    }
  });

  it("trusts exactly one proxy hop on the main app so forged X-Forwarded-For entries give no fresh limit", async () => {
    await connectValkey(valkey);

    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post("/api/auth/login")
        .set("Origin", env.WEB_ORIGIN)
        .set("X-Forwarded-For", `10.0.0.${i + 1}, 203.0.113.20`)
        .send({ email: `forged-${i}@example.com`, password: "wrong-password" });
      expect(res.status).toBe(401);
    }

    // Changing only the earlier (forged) entry still hits the same limit.
    const forgedBlocked = await request(app)
      .post("/api/auth/login")
      .set("Origin", env.WEB_ORIGIN)
      .set("X-Forwarded-For", "192.0.2.99, 203.0.113.20")
      .send({ email: "another@example.com", password: "wrong-password" });
    expect(forgedBlocked.status).toBe(429);
    expect(forgedBlocked.body.error.code).toBe("RATE_LIMITED");

    // Different last address (set by the web proxy) gets its own limit.
    const otherVisitor = await request(app)
      .post("/api/auth/login")
      .set("Origin", env.WEB_ORIGIN)
      .set("X-Forwarded-For", "192.0.2.99, 203.0.113.21")
      .send({ email: "other@example.com", password: "wrong-password" });
    expect(otherVisitor.status).toBe(401);

    // IPv6 addresses in the same /56 share one limit via ipKeyGenerator.
    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post("/api/auth/login")
        .set("Origin", env.WEB_ORIGIN)
        .set("X-Forwarded-For", `2001:db8:abcd:1200::${(i + 1).toString(16)}`)
        .send({ email: `ipv6-${i}@example.com`, password: "wrong-password" });
      expect(res.status).toBe(401);
    }
    const ipv6Blocked = await request(app)
      .post("/api/auth/login")
      .set("Origin", env.WEB_ORIGIN)
      .set("X-Forwarded-For", "2001:db8:abcd:1200::ff")
      .send({ email: "ipv6-extra@example.com", password: "wrong-password" });
    expect(ipv6Blocked.status).toBe(429);

    const keys = await valkey.keys("doclens:rl:auth:*");
    for (const key of keys) {
      expect(key).not.toContain("@example.com");
    }
  });

  it("web/forwarded-for.cjs appends peer IP, handles repeated headers, streams untouched, and survives upgrade", async () => {
    const preloadPath = resolve(process.cwd(), "..", "web", "forwarded-for.cjs");
    const serverScript = `
      const http = require("node:http");
      const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const rawXff = [];
          for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
            if (req.rawHeaders[i].toLowerCase() === "x-forwarded-for") {
              rawXff.push(req.rawHeaders[i + 1]);
            }
          }
          const payload = JSON.stringify({
            xff: req.headers["x-forwarded-for"],
            rawXff,
            distinctXff: req.headersDistinct["x-forwarded-for"],
            body: Buffer.concat(chunks).toString("utf8"),
            remote: req.socket.remoteAddress,
          });
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(payload),
          });
          res.end(payload);
        });
      });
      server.on("upgrade", (req, socket) => {
        const xff = req.headers["x-forwarded-for"] || "";
        socket.end("HTTP/1.1 101 Switching Protocols\\r\\nX-Seen-Xff: " + xff + "\\r\\n\\r\\n");
      });
      server.listen(0, "127.0.0.1", () => {
        process.stdout.write(String(server.address().port) + "\\n");
      });
    `;

    const child = spawn(process.execPath, ["--require", preloadPath, "-e", serverScript], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });

    try {
      const port = await new Promise<number>((resolvePort, rejectPort) => {
        let out = "";
        child.stdout.on("data", (d: Buffer) => {
          out += d.toString("utf8");
          const line = out.split(/\r?\n/)[0];
          if (line && /^\d+$/.test(line.trim())) {
            resolvePort(Number(line.trim()));
          }
        });
        child.once("exit", (code) => rejectPort(new Error(`Child exited early (${code}): ${stderr}`)));
      });

      const sendRaw = (payload: string): Promise<string> =>
        new Promise((resolveResp, rejectResp) => {
          const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
            sock.write(payload);
          });
          let data = "";
          sock.on("data", (chunk) => {
            data += chunk.toString("utf8");
          });
          sock.on("end", () => resolveResp(data));
          sock.on("error", rejectResp);
        });

      const parseJsonBody = (rawHttp: string) => {
        const body = rawHttp.slice(rawHttp.indexOf("\r\n\r\n") + 4);
        return JSON.parse(body) as {
          xff: string;
          rawXff: string[];
          distinctXff: string[];
          body: string;
          remote: string;
        };
      };

      // 1. No header -> peer address only.
      const none = parseJsonBody(
        await sendRaw("GET /a HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
      );
      expect(none.xff).toBe(none.remote);
      expect(none.rawXff).toEqual([none.remote]);
      expect(none.distinctXff).toEqual([none.remote]);

      // 2. Repeated X-Forwarded-For headers + chunked streaming body.
      const repeated = parseJsonBody(
        await new Promise<string>((resolveResp, rejectResp) => {
          const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
            sock.write(
              "POST /stream HTTP/1.1\r\n" +
                "Host: localhost\r\n" +
                "X-Forwarded-For: 198.51.100.1\r\n" +
                "X-Forwarded-For: 198.51.100.2, 198.51.100.3\r\n" +
                "Transfer-Encoding: chunked\r\n" +
                "Connection: close\r\n\r\n" +
                "5\r\nhello\r\n",
            );
            setTimeout(() => sock.write("6\r\n world\r\n0\r\n\r\n"), 20);
          });
          let data = "";
          sock.on("data", (chunk) => {
            data += chunk.toString("utf8");
          });
          sock.on("end", () => resolveResp(data));
          sock.on("error", rejectResp);
        }),
      );
      expect(repeated.xff).toBe(`198.51.100.1, 198.51.100.2, 198.51.100.3, ${repeated.remote}`);
      expect(repeated.rawXff).toEqual([repeated.xff]);
      expect(repeated.distinctXff).toEqual([repeated.xff]);
      expect(repeated.body).toBe("hello world");

      // 3. Upgrade event gets appended header safely.
      const upgradeResp = await sendRaw(
        "GET /ws HTTP/1.1\r\n" +
          "Host: localhost\r\n" +
          "Connection: Upgrade\r\n" +
          "Upgrade: websocket\r\n" +
          "X-Forwarded-For: 203.0.113.9\r\n\r\n",
      );
      expect(upgradeResp).toContain("101 Switching Protocols");
      expect(upgradeResp).toContain("X-Seen-Xff: 203.0.113.9, 127.0.0.1");
      expect(stderr).toBe("");
    } finally {
      child.kill();
    }
  });
});
