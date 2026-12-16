import { existsSync, readFileSync } from "node:fs";
import { beforeEach } from "vitest";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
process.env.UPLOAD_DIR = join(tmpdir(), "doclens-test-uploads");
if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}

// The provider breaker is module state; a test that trips it must not poison the next one.
beforeEach(async () => {
  (await import("../src/lib/providerHealth.js")).resetProviderHealth();
});
