# DocLens — Architecture & Implementation Decisions

## M0: Project Setup

- **Prisma 6 (`^6.6.0`) over Prisma 7:** Prisma 7 changes datasource configuration to `prisma.config.ts`. Staying on Prisma 6 keeps standard `schema.prisma` (`url = env("DATABASE_URL")`) and `prisma migrate deploy` working predictably.
- **API routes mounted under `/api`:** Express mounts routes under `/api` (e.g. `/api/health`) and Next.js rewrites `/api/:path*` to `${API_INTERNAL_URL}/api/:path*`. Keeps paths identical across browser, Next.js rewrite, and Supertest.
- **Optional AI keys in `env.ts` at boot:** `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` default to empty string in `env.ts` so M0 health checks and `docker compose up --build` work immediately after `cp .env.example .env`; AI callers will enforce non-empty keys and return 503 when missing.
- **Compose host Postgres port `5434` (`DB_HOST_PORT`):** Host port 5432 is already bound locally by another project. Mapping `${DB_HOST_PORT:-5434}:5432` avoids port collisions while internal Docker networking still uses `db:5432`.
- **Landing page `/` in M0:** `web/src/app/page.tsx` renders an M0 shell status view instead of redirecting to `/documents` (which does not exist until M2), preventing 404s on `http://localhost:3000`.
- **`shadcn/ui` for web UI primitives:** Approved rule update in `REQUIREMENTS.md` §2 and `RULES.md` §7/§10 to use `shadcn/ui` (`radix-ui`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`, `sonner`) instead of hand-writing all accessible UI primitives from scratch, keeping focus on core RAG logic. Components are added on demand per milestone and kept uncustomized unless needed.
