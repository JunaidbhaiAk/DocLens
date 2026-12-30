import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  CHAT_PORT: z.coerce.number().int().positive().default(4001),
  // Single-process dev/tests keep chat routes mounted on api; Compose sets false when chat runs separately.
  CHAT_ROUTES_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  DATABASE_URL: z.string().min(1),
  TEST_DATABASE_URL: z.string().optional(),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  S3_ENDPOINT: z.string().url().default("http://localhost:19000"),
  S3_REGION: z.string().min(1).default("us-east-1"),
  S3_BUCKET: z.string().min(3).default("doclens"),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  REDIS_URL: z.string().url().default("redis://localhost:16379"),
  // ClamAV. Only the worker talks to it.
  SCANNER_HOST: z.string().min(1).default("localhost"),
  SCANNER_PORT: z.coerce.number().int().positive().default(13310),
  // Jobs one worker process runs at a time.
  WORKER_DOCUMENTS: z.coerce.number().int().positive().default(2),
  WORKER_EXTRAS: z.coerce.number().int().positive().default(3),
  // Jobs all workers together run at a time: the AI providers' limits do not grow with the workers.
  MAX_ACTIVE_DOCUMENTS: z.coerce.number().int().positive().default(4),
  MAX_ACTIVE_EXTRAS: z.coerce.number().int().positive().default(6),
  MAX_FILE_MB: z.coerce.number().int().positive().default(10),
  MAX_DOCS_PER_USER: z.coerce.number().int().positive().default(20),
  MAX_PAGES: z.coerce.number().int().positive().default(50),
  MAX_VISION_PAGES: z.coerce.number().int().positive().default(10),
  // A PDF page whose images cover at least this fraction of it is read by vision (TECH-05).
  VISION_IMAGE_COVERAGE: z.coerce.number().min(0).max(1).default(0.25),
  MAX_CHUNKS_PER_DOC: z.coerce.number().int().positive().default(100),
  MAX_CONTEXT_TOKENS: z.coerce.number().int().positive().default(6000),
  SMALL_SCOPE_MAX_TOKENS: z.coerce.number().int().positive().default(3000),
  // SSE comment sent while an answer is open; must stay under proxy idle timeouts (Next rewrite ~30 s).
  SSE_HEARTBEAT_MS: z.coerce.number().int().positive().default(15_000),
  // Resumable chat streams (TECH-10): flush buffered tokens to Postgres and retain finished rows briefly.
  STREAM_FLUSH_MS: z.coerce.number().int().positive().default(250),
  STREAM_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  // Find all (F3) reads at most this many chunks per question; the receipt reports the shortfall.
  FIND_ALL_MAX_CHUNKS: z.coerce.number().int().positive().default(400),
  RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(8),
  // The fast model reorders search results before the answer (TECH-10). One extra call per question.
  RERANK_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  RERANK_CANDIDATES: z.coerce.number().int().min(2).max(60).default(20),
  RERANK_TIMEOUT_MS: z.coerce.number().int().positive().default(2_500),
  MIN_RELEVANCE: z.coerce.number().min(0).max(1).default(0.35),
  MIN_RELEVANCE_ALT: z.coerce.number().min(0).max(1).default(0.25),
  GEMINI_API_KEY: z.string().default(""),
  LLM_PROVIDER_ANSWER: z.enum(["gemini", "openai"]).default("gemini"),
  LLM_PROVIDER_FAST: z.enum(["gemini", "openai"]).default("gemini"),
  LLM_PROVIDER_REWRITE: z.enum(["gemini", "openai"]).default("gemini"),
  OPENAI_BASE_URL: z.string().url().default("https://integrate.api.nvidia.com/v1"),
  OPENAI_API_KEY: z.string().default(""),
  LLM_MODEL_TRANSCRIBE: z.string().min(1).default("gemini-3.1-flash-lite"),
  LLM_MODEL_ANSWER: z.string().min(1).default("gemini-3.5-flash"),
  LLM_MODEL_FAST: z.string().min(1).default("gemini-3.1-flash-lite"),
  LLM_MODEL_REWRITE: z.string().min(1).default("gemma-4-31b-it"),
  // NIM vision model for PDF pages when Gemini is unavailable. Empty disables the vision fallback.
  LLM_MODEL_VISION_FALLBACK: z.string().default("nvidia/nemotron-3.5-super-vl-120b-a12b"),
  LLM_FALLBACK_MODEL_ANSWER: z.string().default(""),
  LLM_FALLBACK_MODEL_FAST: z.string().default(""),
  LLM_FALLBACK_MODEL_REWRITE: z.string().default(""),
  LLM_THINKING_WATCHOUTS: z.coerce.number().int().min(-1).default(0),
  LLM_THINKING_ANSWER: z.coerce.number().int().min(-1).default(0),
  LLM_MAX_CONCURRENT: z.coerce.number().int().min(1).max(32).default(6),
  EMBEDDING_MODEL: z.string().min(1).default("gemini-embedding-001"),
  EMBEDDING_DIM: z.coerce.number().int().positive().default(1536),
  EMBEDDING_ALT_MODEL: z.string().min(1).default("nvidia/nemotron-3.5-embed-1b"),
  EMBEDDING_ALT_DIM: z.coerce.number().int().positive().default(2048),
  EMBEDDING_PRIMARY: z.enum(["gemini", "alt"]).default("gemini"),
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
