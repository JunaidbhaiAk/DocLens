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

## M7: Eval & Relevance Tuning

- **Keep `MIN_RELEVANCE=0.35`:** Evaluated 25 live questions (`eval/run-eval.ts` against `gemini-embedding-001` 1536-dim L2-normalized + `gemini-2.5-flash`) covering PDF tables, DOCX tables, multi-page facts, cross-document synthesis, 5 unanswerable queries, 1 prompt injection, and a v1→v2 swap. Achieved 100.0% answer accuracy (19/19), 100.0% not-found precision (6/6), 100.0% not-found recall (6/6), and 100.0% citation correctness (19/19), so `MIN_RELEVANCE=0.35` stays unchanged.
- **Normalize DOCX tables before Turndown (`parseDocx.ts`):** `mammoth` emits `<table><tbody><tr><td><p>...</p></td></tr>...` without `<thead>`/`<th>`, causing `turndown-plugin-gfm` to emit raw HTML instead of pipe tables. Promoting the first table row to `<thead><th>` and flattening `<p>` inside cells yields clean GFM tables for `chunker.ts`.

## Free-Tier Boundaries

- **Free-tier quota caps (`env.ts` + `.env.example`):** Set `MAX_FILE_MB=10`, `MAX_DOCS_PER_USER=20`, `MAX_PAGES=50`, `MAX_VISION_PAGES=10`, `MAX_CHUNKS_PER_DOC=100` (`FAILED CONTEXT_LIMIT_EXCEEDED`), and `MAX_CONTEXT_TOKENS=6000` (`CONTEXT_TOO_LARGE` SSE error) so single uploads or oversized chat contexts fail explicitly instead of exhausting free-tier Gemini RPM/TPM quotas.

- **Workspace folders & `shadcn` command palette (`Folder` model + `cmdk`):** Nested folders are capped at 3 levels; `Document.folderId` uses `onDelete: SetNull` in Postgres while `DELETE /api/folders/:id` atomically redacts citations, deletes subtree documents, removes stored files, and deletes the folder tree so disk cleanup is never bypassed. Installed `shadcn` `command` component (which added `cmdk`) and wrapped the app with `next-themes` per `docs/UI_ENHANCEMENT.md`.
