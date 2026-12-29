# DocLens — Code Rules (for Claude, Gemini, and humans)

These rules are strict. "MUST" and "NEVER" are not suggestions. If a rule blocks you, stop and say so.
Don't work around it. REQUIREMENTS.md defines _what_ to build; this file defines _how_.

## 0. Golden Rules

1. **NEVER** read or write user data without `userId` from `req.userId` (set by `requireAuth`). Never take a userId from the body, query, or params.
2. **NEVER** query `Chunk` for answering outside `api/src/chat/retrieval.ts`.
3. **NEVER** log document text, questions, answers, prompts, passwords, cookies, or API keys. Log IDs, counts, durations, and error codes only.
4. **NEVER** commit secrets. New env vars go in `env.ts` (zod) and `.env.example` (placeholder).
5. **NEVER** use `$queryRawUnsafe` or `$executeRawUnsafe`, and never build SQL with string concatenation. Use tagged `$queryRaw` and `Prisma.sql`.
6. Other users' resources return **404**, never 403.
7. Every prompt string lives in `api/src/chat/prompts.ts`. Every LLM call goes through `lib/llm.ts`, and every embedding call through `lib/embeddings.ts` (they use the transport clients `lib/geminiClient.ts` and `lib/openaiCompat.ts`; nothing else calls a provider).
8. Work one milestone at a time. Run `npm run typecheck && npm test` before every commit. Keep commits small.

## 1. Don't Over-Engineer

- Build only what REQUIREMENTS.md asks for. No "future-proof" options, plugin systems, or config for things that never change.
- **No new dependencies** beyond the allowlist (§10) without a one-line justification in `docs/decisions.md`.
- No abstraction until there's a second real use. Don't write interfaces with one implementation, except `llm.ts` and `embeddings.ts`, which tests replace with fakes.
- No classes unless there's state to hold. Prefer plain functions and modules.
- No generic repository, DI container, event bus, or base controller.
- Files stay under ~250 lines and functions under ~50 lines. Split by responsibility, not by layer count.
- Copy three similar lines rather than writing a clever helper.
- Comments explain **why**, not what. No commented-out code.

## 2. TypeScript

- `strict: true` and `noUncheckedIndexedAccess: true`. **No `any`.** Use `unknown` and narrow it. No `@ts-ignore`. `@ts-expect-error` only with a reason.
- Both apps use ESM (`"type": "module"` in api).
- Use `import type` for type-only imports.
- Validate every external input with zod: request bodies, params, env, and LLM JSON output. Infer types with `z.infer`.
- Use `const` by default and early returns. No nested ternaries.
- Naming: `camelCase` for variables and functions, `PascalCase` for types and components, `SCREAMING_SNAKE` for constants. Backend files use `kebab.case.ts` patterns like `documents.service.ts`. React components use `PascalCase.tsx`.

## 3. Backend (Express)

- Layout per feature: `x.routes.ts` (HTTP only: parse, validate, call the service, send a response), `x.service.ts` (logic + Prisma), `x.schemas.ts` (zod).
- Services take `userId` as their **first parameter**: `getDocument(userId, documentId)`.
- Load owned resources through one helper per resource that throws a 404 `AppError`, for example `getOwnedDocument(userId, id)`.
- Wrap every async route with `asyncHandler`. Throw `new AppError(status, CODE, userMessage)`. The central `errorHandler` formats `{ error: { code, message } }` and logs unknown errors with only `{ err.name, err.message, requestId }`.
- Never send stack traces or Prisma errors to the client.
- Status codes: 200/201/204 success, 400 validation, 401 no session, 404 not found or not yours, 409 conflict, 413 too large, 429 rate limit, 500 unknown, 503 AI provider down.
- Background work goes through a `Job` row (`jobs/jobStore.ts`) and writes its results only inside `commitJob`, which checks the worker's lease.
- Multi-step writes (swap, delete + redact) use a single `prisma.$transaction`. Delete stored files **after** the transaction commits.
- Every external call (LLM, embeddings) has a timeout (60s generation, 30s others) and at most 3 retries with exponential backoff, on 429/5xx/network errors only.

## 4. Prisma & SQL

- One client in `lib/prisma.ts`. Never create another one.
- Use Prisma's query API for everything except: the vector column, full-text search, and job leases (`jobs/jobLease.ts`). Those use tagged raw SQL.
- In raw SQL, quote identifiers: `"Chunk"`, `"documentId"`. Cast UUID params with `::uuid`. Pass vectors as the string `'[0.1,0.2,…]'` with `::vector`.
- Optional SQL fragments use `Prisma.sql` / `Prisma.empty`. Never interpolate raw strings.
- Schema changes go through `prisma migrate dev --name <what>` only. Edit the generated SQL only to add the pgvector extension, if needed.
- Use `select` to return only the fields the client needs. Never return `passwordHash`, `tokenHash`, `storageKey`, or `embedding`.

## 5. Security & Privacy

- Passwords use argon2id. Session tokens come from `crypto.randomBytes(32)`; store only their sha256 hash.
- Cookie `sid`: httpOnly, SameSite=Lax, Secure in production, path `/`.
- `helmet()` and rate limits (auth 10/min, ask 30/min, upload 20/min per user). The Origin check runs on all non-GET routes.
- Uploads are validated by magic bytes. Storage keys are `{userId}/{versionId}` only, in a private bucket reached only through `lib/storage.ts`. Never use a user-supplied filename in a key or path. Never make the bucket public or hand out signed links.
- Files are served with the stored MIME type, `X-Content-Type-Options: nosniff`, and only after an ownership check.
- Document text in prompts is always inside `<sources>`, and `</source>` is escaped.
- Frontend Markdown rendering: `skipHtml`, no images, links rendered as text. Never use `dangerouslySetInnerHTML`.

## 6. RAG / LLM Code

- `llm.ts` and `embeddings.ts` are the only modules that call AI providers. Two providers, keys from env only: Google Gemini (`@google/genai` via `geminiClient.ts`, `GEMINI_API_KEY`) and an OpenAI-compatible endpoint (NVIDIA NIM by default, `openaiCompat.ts`, `OPENAI_BASE_URL` + `OPENAI_API_KEY`).
- **No single provider outage may stop the product: add a fallback, never replace a provider** (TECH-03). Every text call goes through `withTextFallback` (`textFallback.ts`); the provider per role comes from `LLM_PROVIDER_ANSWER|FAST|REWRITE` + `LLM_MODEL_*`, and the model on the other provider from `LLM_FALLBACK_MODEL_*`. `providerHealth.ts` is the circuit breaker. A streamed answer may fall back only before its first token, and the user's stop never triggers a fallback.
- `llm.ts` exports small named functions only: `streamAnswer`, `rewriteQuery`, `generateOverview`, `transcribePage`, `summarizeVersionChanges`, `extractWatchOuts`, `extractFindAllItems`, `extractKeyDates`, `rerankChunks`. Model names come from env. `transcribePage` sends a single PDF page inline as `application/pdf` to Gemini (or the page rendered to PNG when the source PDF is owner-password encrypted, TECH-07 F8), and the page rendered to PNG to the NIM vision fallback (`LLM_MODEL_VISION_FALLBACK`).
- `embeddings.ts` writes two vector columns per chunk: `embedding` (Gemini `EMBEDDING_MODEL`, `outputDimensionality: EMBEDDING_DIM` = 1536, `taskType` `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`) and `embeddingAlt` (NIM `EMBEDDING_ALT_MODEL`, `EMBEDDING_ALT_DIM` = 2048, `input_type` `passage` / `query`). L2-normalize every vector. **Never compare vectors from different models**: a question searches the column of the provider that embedded it, with that column's threshold (`MIN_RELEVANCE` / `MIN_RELEVANCE_ALT`). A missing column is filled by the `EMBED_BACKFILL` job, never by re-upload.
- NIM free endpoints are under NVIDIA API Trial terms: development and testing only, sample documents only.
- LLM JSON output is parsed with zod. If parsing fails, retry once, then degrade gracefully (for example, no overview). Never crash ingestion over an overview.
- The citation validator and chunker are **pure functions** with unit tests. Keep them free of I/O.
- Don't add answer features that bypass the validator, such as "answer from general knowledge".
- The token estimate is `Math.ceil(chars / 4)` everywhere. Don't add a tokenizer dependency.

## 7. Frontend (Next.js)

- App Router. Pages are server components by default, and interactive pieces are `"use client"` components.
- All API calls go through `lib/api.ts` (relative `/api/...`, `credentials: "include"`). On 401, redirect to `/login`.
- Streaming uses `lib/stream.ts`: `fetch` POST and read `response.body` line by line. `EventSource` can't POST.
- State lives in `useState`/`useReducer` plus small custom hooks. No global state library and no data-fetching library.
- Polling uses `setInterval` inside `useEffect` with cleanup, and only while something is processing.
- Styling: Tailwind utility classes and shadcn/ui primitives in `components/ui` (only add components when a milestone needs them; don't customize generated components unless needed). No CSS-in-JS and no heavy UI kits.
- Every async UI has loading, empty, and error states. Buttons are disabled while their request runs.
- Accessibility: semantic elements, `<label>` for every input, focus-visible styles, dialogs trap focus and close on Esc.
- Show user-facing error text from the API's `error.message`. Never show raw errors.

## 8. Testing

- Vitest. API integration tests use Supertest against a real Postgres (`TEST_DATABASE_URL`), a real RustFS and a real Valkey. Reset tables in `beforeEach`.
- Replace `llm.ts` and `embeddings.ts` with fakes in tests (`vi.mock`). Fake embeddings are deterministic: hash words into a normalized 1536-length vector so similar text gives similar vectors.
- Every bug fix comes with a test that fails before the fix.
- Required test files and cases are listed in REQUIREMENTS.md §12. Don't delete or weaken a test to make it pass.

## 9. Git & Workflow (for the agent)

- Before coding: restate the task in 2–4 bullets, list the files you'll touch, then implement.
- Work only on the current milestone. Don't refactor unrelated code.
- After coding: typecheck, run tests, and fix failures before reporting done.
- Use Conventional Commits: `feat(chat): validate citations server-side`, `fix(ingest): keep table header on split`, `test(isolation): …`.
- When you make a choice not covered by REQUIREMENTS.md, add 2–3 lines to `docs/decisions.md` (decision, why, alternative rejected).
- When a test, review, or the user shows you were wrong, add an entry to `docs/ai-log.md`: date, what you did, how it was caught, the fix.
- Ask the human before: adding a dependency, changing the schema in a way that isn't in REQUIREMENTS.md, or changing any rule in this file.
- Start each milestone from an up-to-date main: `git checkout main && git pull && git checkout -b milestone/m<n>-<name>`
- Never commit directly to main (except the M0 init commit). Never force-push.
- Commit at each working checkpoint, only after `npm run typecheck && npm test` pass. Stage files explicitly; never stage .env or secrets.
- Commit messages: `type(scope): plain-English summary` (≤72 chars), plus 1–2 lines on why.
  Good: `feat(auth): let users sign up and log in` · Bad: `update files`, `fix bug`, `WIP`
- When the milestone is done and tests pass: push, then `gh pr create --base main` with title `M<n>: <what users can now do>` and a body listing what changed and the real test output.
- Then stop and wait. Merge only when told, with `gh pr merge --merge --delete-branch` (no squash: commit history is graded).
- Log mistakes in docs/ai-log.md and decisions in docs/decisions.md.

## 10. Dependency Allowlist

**api:** express, helmet, cookie-parser, express-rate-limit, multer, zod, @prisma/client, prisma, argon2, pino, pino-http, @google/genai, pdfjs-dist, pdf-lib, @napi-rs/canvas (PDF page rendering for the vision fallback only), mammoth, jszip (reading .docx parts mammoth skips), turndown, turndown-plugin-gfm, file-type, @aws-sdk/client-s3 (any S3-compatible storage), ioredis, rate-limit-redis, bullmq · dev: typescript, tsx, vitest, supertest, @types/_
**web:** next, react, react-dom, tailwindcss, @tailwindcss/postcss, react-markdown, remark-gfm, react-pdf, cn (clsx + tailwind-merge), class-variance-authority, lucide-react, radix-ui, sonner, next-themes · dev: typescript, @types/*, shadcn, tw-animate-css

## 11. Known Gotchas (read before M0, M3, M4)

- `file-type` is ESM-only, so the api must be ESM.
- pdfjs in Node: import `pdfjs-dist/legacy/build/pdf.mjs`. Only extract text, except the vision fallback, which may render a page to PNG with `@napi-rs/canvas` (pages capped by `MAX_VISION_PAGES`, rendered one at a time, never written to disk).
- `react-pdf` needs its worker configured (`pdfjs.GlobalWorkerOptions.workerSrc`) and must be loaded client-side only (`dynamic(..., { ssr: false })`).
- Prisma can't write `Unsupported` columns. Insert chunks and embeddings with `$executeRaw`.
- Next.js `rewrites` are computed at **build time**. Pass `API_INTERNAL_URL` as a Docker build arg (see docker-compose).
- SSE through the rewrite: set `Cache-Control: no-transform`, call `res.flushHeaders()`, and don't add compression middleware. Verify streaming in M4 before building more UI.
- `argon2` needs a glibc image. Use `node:26-slim`, not alpine.
- Run `prisma migrate deploy` on api container start, before the server starts.

## 12. Forbidden

`any` · `$queryRawUnsafe` · `dangerouslySetInnerHTML` · secrets in code · logging content · user filenames in paths ·
queries without a userId filter · chunk queries outside retrieval.ts · prompts outside prompts.ts · new deps without a note ·
skipping tests to "save time" · editing REQUIREMENTS.md or RULES.md without asking.

## 13. Definition of Done (every task)

- [ ] Meets the REQUIREMENTS.md section it implements
- [ ] Typecheck clean, tests green, new logic tested
- [ ] Loading, empty, and error states in the UI, if UI was touched
- [ ] No rule in §0 or §12 broken
- [ ] decisions.md and ai-log.md updated if relevant
- [ ] Committed with a Conventional Commit message
