# DocLens — Architecture & Implementation Decisions

## M0: Project Setup

- **Prisma 6 (`^6.6.0`) over Prisma 7:** Prisma 7 changes datasource configuration to `prisma.config.ts`. Staying on Prisma 6 keeps standard `schema.prisma` (`url = env("DATABASE_URL")`) and `prisma migrate deploy` working predictably.
- **API routes mounted under `/api`:** Express mounts routes under `/api` (e.g. `/api/health`) and Next.js rewrites `/api/:path*` to `${API_INTERNAL_URL}/api/:path*`. Keeps paths identical across browser, Next.js rewrite, and Supertest.
- **Optional AI key in `env.ts` at boot:** `GEMINI_API_KEY` defaults to empty string in `env.ts` so M0 health checks and `docker compose up --build` work immediately after `cp .env.example .env`; AI callers will enforce a non-empty key and return 503 when missing.
- **Compose host Postgres port `5434` (`DB_HOST_PORT`):** Host port 5432 is already bound locally by another project. Mapping `${DB_HOST_PORT:-5434}:5432` avoids port collisions while internal Docker networking still uses `db:5432`.
- **Landing page `/` in M0:** `web/src/app/page.tsx` renders an M0 shell status view instead of redirecting to `/documents` (which does not exist until M2), preventing 404s on `http://localhost:3000`.
- **`shadcn/ui` for web UI primitives:** Approved rule update in `REQUIREMENTS.md` §2 and `RULES.md` §7/§10 to use `shadcn/ui` (`radix-ui`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, `sonner`) instead of hand-writing all accessible UI primitives from scratch, keeping focus on core RAG logic. Components are added on demand per milestone and kept uncustomized unless needed.

## Switch AI Provider to Google Gemini

- **Single provider and single key (`@google/genai` + `GEMINI_API_KEY`):** Switched all generation, query rewriting, overviews, inline `application/pdf` page transcription (`gemini-2.5-flash`), and embeddings (`gemini-embedding-001`) to Google Gemini via `@google/genai`, replacing Anthropic + OpenAI so the stack needs only one API key and SDK.
- **Keep embedding dimension at 1536:** Configured `gemini-embedding-001` with `outputDimensionality: 1536` (`EMBEDDING_DIM=1536`) instead of 3072 so `api/prisma/schema.prisma` (`vector(1536)`) stays unchanged without a migration; `lib/embeddings.ts` L2-normalizes returned vectors (required below 3072) and sets `taskType` (`RETRIEVAL_DOCUMENT` vs `RETRIEVAL_QUERY`).

## M1: Auth & Security Middleware

- **Origin check behavior (`originCheck.ts`):** On mutating requests, if `Origin` is present it must match `WEB_ORIGIN` (else 403); if `Origin` is absent, `Referer` origin is checked when present; non-browser clients (Supertest, curl, eval script) without browser origin headers are allowed while `SameSite=Lax` protects browser sessions.
- **Auth rate limiter skipped in `test` env:** `express-rate-limit` (10 req/min on `/api/auth/signup` and `/api/auth/login`) skips when `NODE_ENV === "test"` so multi-file Supertest suites creating test users from localhost do not trigger false 429 failures.
