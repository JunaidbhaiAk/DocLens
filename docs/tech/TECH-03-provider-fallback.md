# TECH-03: Provider fallback (Gemini ⇄ NVIDIA NIM)

Status: approved by the product owner, 2026-12-16. Branch `tech/provider-fallback` from `feat/master`.
Audience: the coding agent who builds it, and the reviewer.

## Why

The Gemini key was suspended on 2026-12-16. Everything that embeds failed, which took down upload
and chat even though text generation already runs on NVIDIA NIM (TECH-02). The owner's rule:
**add a fallback, do not replace Gemini.** No single provider outage may stop the product.

## Probe results (2026-12-16, owner-approved calls)

- `nvidia/nemotron-3.5-embed-1b` via `POST {OPENAI_BASE_URL}/embeddings`: **2048 dims**, already
  L2-normalised, 320–534 ms, accepted a 3,084-token input with `truncate: "NONE"`.
  Body: `{ model, input: string[], input_type: "query" | "passage", encoding_format: "float", truncate }`.
- Cosine for one question: relevant passage 0.737, same document but off-topic 0.256, unrelated 0.088.
  Starting not-found threshold **0.40**, to be tuned by the eval.
- `nvidia/llama-3.2-nv-embedqa-1b-v1` is listed in `/v1/models` but returns 404 for this account.
  Listed ≠ callable: probe before choosing a model.

## Key constraint

Text output does not depend on the model, so text calls can fall back per call. **Embeddings
cannot**: a NIM query vector cannot be compared with Gemini chunk vectors. Every chunk therefore
stores both vectors, and a query searches the column of whichever provider answered it.

## Design

### A1. Circuit breaker + fallback classifier (`api/src/lib/providerHealth.ts`, new; `retryPolicy.ts`)

- In-memory `markDown(provider, ms)` / `isDown(provider)` for `"gemini" | "openai"`. One process,
  no persistence (`// ponytail:` comment naming the ceiling: per-process, lost on restart).
- Durations: auth or permission (401/403) and terminal quota → 10 min. 5xx/timeout/network after the
  in-request retries → 60 s.
- New `shouldFallback(err)`. True for 401, 403, 404, 429, 5xx, timeouts (`TimeoutError`, `AbortError`
  from our own timeout, plain `Error("Timeout")`), network errors, `AI_UNAVAILABLE` (empty or invalid
  model output), and terminal quota. **False** when the caller's own `AbortSignal` is aborted (user
  pressed stop) and for our own limits (`CONTEXT_LIMIT_EXCEEDED`, `TOO_MANY_PAGES`, `NO_TEXT`).
- **Fallback ≠ retry.** A 403 is not retried (existing `isRetryableProviderError` stays as is) but it
  does trigger a fallback.

### A2. Text fallback (`api/src/lib/llm.ts`)

Applies to `generateOverview`, `rewriteQuery`, `summarizeVersionChanges`, `extractWatchOuts`,
`streamAnswer`.

- Each function already has a Gemini branch and an OpenAI branch. Wrap them as two closures and run
  `withTextFallback(op, primaryProvider, { gemini, openai })`:
  1. If the primary is down (breaker), go straight to the fallback.
  2. Run the primary. On `shouldFallback(err)`, `markDown` the primary and run the fallback once.
  3. If the fallback is down or fails, throw the **primary's** error (existing error paths and codes
     stay unchanged).
- New env: `LLM_FALLBACK_MODEL_ANSWER`, `LLM_FALLBACK_MODEL_FAST`, `LLM_FALLBACK_MODEL_REWRITE`. Each is
  the model on the *other* provider. Empty, or the other provider's key missing → fallback disabled for
  that role. The owner's `.env` (primary NIM): `gemini-3.5-flash`, `gemini-3.1-flash-lite`,
  `gemini-3.1-flash-lite`. Document the reverse example (primary Gemini → fallback NIM models) in
  `.env.example`.
- **Streaming rule:** `streamAnswer` may fall back only if **no token has been emitted yet**. After the
  first token, keep today's error path. Never stream two answers into one reply.
- Log every switch once: `logger.warn({ op, from, to, errName, status }, "LLM provider fallback")`.
  No prompt text, no document text, no keys.

### A3. Embedding fallback

- **Migration:**
  - add `"embeddingAlt" vector(2048)` (nullable) to `Chunk`;
  - make the existing `"embedding"` nullable;
  - add `EMBED_BACKFILL` to the `JobType` enum.
  Exact search (no HNSW, REQUIREMENTS §2), so 2048 dims is fine.
- **Env:** `EMBEDDING_ALT_MODEL` (default `nvidia/nemotron-3.5-embed-1b`), `EMBEDDING_ALT_DIM` (2048),
  `EMBEDDING_PRIMARY` (`gemini` | `alt`, default `gemini`), `MIN_RELEVANCE_ALT` (default 0.40).
  The alt provider is the OpenAI-compatible endpoint (`OPENAI_BASE_URL`, `OPENAI_API_KEY`). Alt is
  disabled when `OPENAI_API_KEY` is empty.
- **`openaiCompat.ts`:** add `embedTexts(model, texts, inputType)` calling `/embeddings`
  (`input_type` `passage` for chunks, `query` for questions, `truncate: "END"`), with the existing
  timeout, retry wrapper and dimension check.
- **`embeddings.ts`:**
  - `embedDocuments(texts)` → `{ primary: number[][] | null, alt: number[][] | null }`. Run both
    providers in parallel (`Promise.allSettled`), skipping any provider the breaker marks down. If
    both fail, throw (the existing `EMBEDDING_FAILED` / quota handling and Phase 2 retry apply).
  - `embedQuery(text)` → `{ column: "embedding" | "embeddingAlt", vector }`. Try `EMBEDDING_PRIMARY`
    first and fall back to the other on `shouldFallback`. If both fail, return `null`.
  - Remove the "Embeddings ALWAYS use Gemini" comment.
- **Ingestion (`pipeline.ts`):**
  - Insert both columns (`NULL` for a side that failed).
  - If exactly one side failed, finish the version as READY and enqueue
    `EMBED_BACKFILL(versionId)` through `enqueueJob`.
- **Retrieval (`retrieval.ts`):**
  - Vector leg: query `embedQuery`'s column with `AND c."<column>" IS NOT NULL`.
  - Use `MIN_RELEVANCE` for `embedding` and `MIN_RELEVANCE_ALT` for `embeddingAlt`. Return the
    threshold or column so `chat.service.ts`'s `belowThreshold` uses the right value.
  - **If `embedQuery` returns `null`, skip the vector leg** and run keyword-only RRF (the existing
    `keywordCount > 0` rule still gates not-found).
  - Log `retrievalMode: "vector" | "vector-alt" | "keyword-only"`.
- **Backfill job (`jobQueue.ts`):**
  - `EMBED_BACKFILL` loads the version's chunks where either column is NULL. It embeds `embedText`
    with the missing provider(s), using `input_type` `passage`, and updates those rows in batches.
    If the provider is down, it follows the normal Phase 2 job retry policy.
  - **Startup sweep:** in `cleanup.ts` next to `recoverInterruptedVersions`, enqueue one
    `EMBED_BACKFILL` per READY current version that has chunks with a NULL column and whose missing
    provider is configured. The owner's existing documents get NIM vectors this way, with **no
    re-upload and no re-parse**.

### A4. PDF vision degrade (`parsePdf.ts`)

- On a `transcribePage` failure the page already keeps its text layer (`fallbackPages`), except for
  daily quota, which is re-thrown. Change it so that daily quota also marks Gemini down and falls back
  to the text layer instead of failing the document.
- Skip Gemini vision entirely while the breaker marks it down.
- **Phase B (not this task):** NVIDIA vision (`nvidia/nemotron-3.5-super-vl-120b-a12b`) needs pages
  rendered to PNG. That needs a new dependency and a RULES §10 justification. Owner decision later.

## Docs

- `docs/decisions.md`: one entry ("fallback not replace; dual vector columns because vectors aren't
  comparable across models; keyword-only last resort").
- REQUIREMENTS: update the AI line in §2 and the `Chunk` / embeddings description to mention the alt
  column and fallback. Keep edits minimal.
- `.env.example`, `docker-compose.yml` (pass the new env vars), `README.md` provider section.
- TECH-01 §8: add the eval row (below).

## Tests (definition of done)

1. **Unit:**
   - `shouldFallback` matrix, including 403, 404, 429, 5xx, timeouts, user abort → false, and
     `NO_TEXT` → false;
   - breaker skip and expiry (fake timers).
2. **Text fallback:**
   - primary 403 → fallback model used, and the next call skips the primary while it is marked down;
   - `streamAnswer`: primary fails before the first token → fallback streams; fails after a token →
     no fallback (existing error).
3. **Ingestion:**
   - Gemini embed fails → chunks get `embeddingAlt` only, version READY, `EMBED_BACKFILL` enqueued;
   - both fail → existing Phase 2 retry path.
4. **Retrieval:**
   - primary down → searches `embeddingAlt` with `MIN_RELEVANCE_ALT`;
   - both down → keyword-only still answers when keywords match.
5. **Backfill job** fills the missing column. The startup sweep enqueues for versions with NULL columns
   and is idempotent (run twice → one job).
6. `cd api && npm run typecheck && npm test` green; `cd web && npm run typecheck` green.
7. **Real stack, owner's current situation (Gemini key suspended):**
   - rebuild `docker compose up -d --build api web`;
   - confirm the startup sweep backfills existing documents;
   - upload `eval/docs/tenancy-agreement.md`, then ask a question, a follow-up and an unanswerable
     question in chat;
   - run the **full eval** (`eval/run-eval.ts`) and tune `MIN_RELEVANCE_ALT` until not-found recall
     and answer/citation pass rate match the TECH-02 results (23/23, 6/6 including Q23, 3/3
     follow-ups);
   - record numbers in TECH-01 §8.

Sample documents only (NIM trial terms). Effort: about 1.5–2 days. One migration.

---

## Phase B: NIM vision fallback for PDF pages (approved 2026-12-16)

Goal: when Gemini vision is unavailable, scanned and table pages are read by NIM vision instead of
falling back to the (often empty or garbled) PDF text layer. Gemini stays the primary.

### Dependency (RULES §10, approved)

`@napi-rs/canvas`: prebuilt binaries for Windows and `node:20-slim` (glibc), so no native build step.
It renders a page with the existing `pdfjs-dist`. Add a one-line entry to `docs/decisions.md`.
RULES §10 and §11 already list it, with these limits: render only for the vision fallback, one page
at a time, pages capped by `MAX_VISION_PAGES`, never written to disk.

### Design

- **`api/src/ingestion/renderPage.ts` (new):**
  - `renderPdfPageToPng(pdfBuffer, pageIndex): Promise<string>` returns base64 PNG.
  - Use `pdfjs-dist/legacy/build/pdf.mjs` with a canvas from `@napi-rs/canvas`.
  - Scale so the long side is about 1600 px (cap it; keep tokens and memory bounded). White background.
  - Known risk: pdfjs 4.x's built-in Node canvas factory expects the `canvas` package. Pass a custom
    `canvasFactory`, or render into an `@napi-rs/canvas` context, and polyfill `Path2D` / `ImageData`
    on `globalThis` only if pdfjs needs them.
  - Must work under **Node 20** (the Docker image), not only the local Node 26
    (see `docs/ai-log.md`, 2026-12-10 pdfjs entry).
- **`llm.ts`, `transcribePage`:**
  - New signature `transcribePage(input: { pdfBase64: string; renderPng: () => Promise<string> })`.
    `renderPng` is lazy: render only when the fallback is actually needed.
  - Primary: Gemini as today.
  - Fallback: `chat/completions` on `LLM_MODEL_VISION_FALLBACK` (default
    `nvidia/nemotron-3.5-super-vl-120b-a12b`; empty disables it). Send the same `PROMPTS.transcribePage`
    text plus an `image_url` with `data:image/png;base64,...`, reasoning off, and the existing
    transcribe timeout.
  - Use the TECH-03 rules: `shouldFallback`, breaker (Gemini marked down → go straight to NIM),
    `logProviderFallback("transcribePage", ...)`.
  - Update the "ALWAYS uses Gemini" comment.
- **`parsePdf.ts`:**
  - `transcribeSinglePdfPage` passes `renderPng: () => renderPdfPageToPng(buffer, pageIndex)`.
  - While Gemini is down, call `transcribePage` (which goes straight to NIM). Don't skip vision any more.
  - If both providers fail, the page keeps its text layer (unchanged).
  - `parseStats` records which provider read each vision page (for example `visionProvider` counts).
- **Env and docs:**
  - `LLM_MODEL_VISION_FALLBACK` in `env.ts`, `.env.example`, `docker-compose.yml`, README.
  - REQUIREMENTS: one line where PDF transcription is described.

### Probe first (owner-approved quota)

Before wiring everything, render one page of `eval/docs/benefits-handbook.pdf`. Send it to the VL
model and confirm it accepts `image_url` data URIs, the latency per page, and that the output is
sensible Markdown. If the model rejects it or is unusable, stop and report; do not switch to another
model without saying so.

### Tests (definition of done)

1. **Real render test, no mocks:** render page 1 of an `eval/docs` PDF. The result is a valid PNG
   (signature check), long side ≤ 1600 px, non-blank.
2. **Fixture:** generate `api/test/fixtures/scanned-sample.pdf`, an image-only PDF (render pages of
   `eval/docs/security-policy.pdf` to PNG and embed them with `pdf-lib`), and commit it if it is
   small (< 300 KB). It has no text layer, so the pages need vision.
3. **Fallback tests with mocked providers:**
   - Gemini 403 → NIM called with an `image_url` part;
   - Gemini marked down → NIM called without trying Gemini;
   - both fail → page keeps its text layer, document still READY;
   - `renderPng` is not called when Gemini succeeds.
4. `cd api && npm run typecheck && npm test` green; `cd web && npm run typecheck` green.
5. **Real stack, Gemini still suspended:**
   - `docker compose up -d --build api` (proves the dependency and rendering work on Node 20 in the image);
   - upload the scanned fixture: READY, pages read by NIM vision (logs plus `parseStats`), and a
     question about its content answered with a citation;
   - re-run the full eval: no regression from the TECH-03 results;
   - record the per-page vision latency in TECH-01 §8.
