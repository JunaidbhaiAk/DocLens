import { existsSync, readFileSync } from "node:fs";
import { beforeEach } from "vitest";
import { resolve } from "node:path";
import { ensureSharedFakeScanner } from "./fakeScanner.js";

function loadRootEnvIfPresent(): void {
  const envPath = resolve(process.cwd(), "..", ".env");
  if (!existsSync(envPath)) {
    return;
  }

  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadRootEnvIfPresent();
if (process.env.LIVE_LLM_TESTS !== "1") {
  process.env.LLM_PROVIDER_ANSWER = "gemini";
  process.env.LLM_PROVIDER_FAST = "gemini";
  process.env.LLM_PROVIDER_REWRITE = "gemini";
  process.env.GEMINI_API_KEY = "test-key";
  process.env.OPENAI_API_KEY = "test-key";
}
process.env.NODE_ENV = "test";
if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
// Always the throwaway services of docker-compose.test.yml, never what .env points at: tests empty the bucket.
// Bucket and Valkey database follow the test database's name, so parallel shards stay apart.
const testDbName = new URL(process.env.DATABASE_URL ?? "postgresql://localhost/doclens_test").pathname.slice(1);
process.env.S3_ENDPOINT = process.env.TEST_S3_ENDPOINT ?? "http://localhost:19000";
process.env.S3_BUCKET = testDbName.replaceAll("_", "-");
process.env.S3_ACCESS_KEY_ID = "doclens-test";
process.env.S3_SECRET_ACCESS_KEY = "doclens-test-secret";
process.env.S3_FORCE_PATH_STYLE = "true";
process.env.REDIS_URL = `${process.env.TEST_REDIS_URL ?? "redis://localhost:16379"}/${/\d+$/.exec(testDbName)?.[0] ?? "0"}`;
// Started before env.ts loads so every test talks to the fake scanner over TCP, never ClamAV.
const fakeScanner = await ensureSharedFakeScanner();
process.env.SCANNER_HOST = fakeScanner.host;
process.env.SCANNER_PORT = String(fakeScanner.port);

// The provider breaker is module state; a test that trips it must not poison the next one.
beforeEach(async () => {
  (await import("../src/lib/providerHealth.js")).resetProviderHealth();
});
