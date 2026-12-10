import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  TEST_DATABASE_URL: z.string().optional(),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  UPLOAD_DIR: z.string().min(1).default("./uploads"),
  MAX_FILE_MB: z.coerce.number().int().positive().default(25),
  MAX_DOCS_PER_USER: z.coerce.number().int().positive().default(50),
  MAX_PAGES: z.coerce.number().int().positive().default(200),
  MAX_VISION_PAGES: z.coerce.number().int().positive().default(30),
  RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(8),
  MIN_RELEVANCE: z.coerce.number().min(0).max(1).default(0.35),
  LLM_MODEL_ANSWER: z.string().min(1).default("claude-sonnet-4-20250514"),
  LLM_MODEL_FAST: z.string().min(1).default("claude-haiku-4-5-20251001"),
  EMBEDDING_MODEL: z.string().min(1).default("text-embedding-3-small"),
  ANTHROPIC_API_KEY: z.string().default(""),
  OPENAI_API_KEY: z.string().default(""),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const invalidFields = parsed.error.issues.map((issue) => issue.path.join(".") || "unknown");
    console.error("Invalid environment configuration:", invalidFields.join(", "));
    process.exit(1);
  }
  return parsed.data;
}

export const env: Env = loadEnv();
