import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./test/setup.ts"],
    fileParallelism: false,
    // Integration tests do real password hashing, Postgres and PDF work. On a busy machine that passes
    // the 5 s vitest default with nothing wrong. A real hang still fails.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
