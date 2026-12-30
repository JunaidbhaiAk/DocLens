# DocLens

Private document Q&A workspace built from scratch with retrieval-augmented generation (RAG), strict user isolation, versioned indexing, and server-verified inline citations.

> _"DocLens refuses rather than guesses. An answer is only shown if every claim cites a passage from the current version, checked on the server."_

---

## Quick Start

1. Copy the example environment file and add your Google Gemini API key:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` and set `GEMINI_API_KEY=...` (all other defaults work out of the box).

2. Build and start PostgreSQL (with `pgvector`), the file storage, Valkey, the virus scanner, the Express API, the document worker, and the Next.js web app:

   ```bash
   docker compose up --build
   ```

3. Open [http://localhost:3000](http://localhost:3000), sign up for an account, upload PDF / DOCX / TXT / MD files, and ask questions.

> **Memory note:** the virus scanner (ClamAV) needs about 1 GB of memory. Documents uploaded in its first minute wait and start by themselves.

> **Port note:** `docker-compose.yml` exposes Postgres on host port `5434` by default (`DB_HOST_PORT=5434`) to avoid colliding with any local Postgres on `5432`, while containers talk over `db:5432`.

---

## Architecture

```mermaid
flowchart LR
  Browser["Browser (Next.js App Router)"] -->|"/api/* (rewrite + SSE)"| Web["web container (:3000)"]
  Web -->|"API_INTERNAL_URL"| Api["api container (:4000, Express)"]
  Api -->|"Prisma + raw SQL ($queryRaw)"| Db["db (PostgreSQL 16 + pgvector)"]
  Api -->|"S3 API, {userId}/{versionId}"| Files["storage (RustFS, S3-compatible)"]
  Api -->|"Rate limits, locks, provider health"| Valkey["valkey (Redis-compatible)"]
  Api -->|"Job messages (BullMQ)"| Valkey
  Valkey -->|"Job messages"| Worker["worker container (documents and extras queues)"]
  Worker -->|"Claims jobs, writes results"| Db
  Worker -->|"Read uploaded files"| Files
  Worker -->|"Scan before opening"| Scanner["scanner (ClamAV)"]
  Worker -->|"Open PDF and Word files"| Parser["locked-down process, one per request"]
  Worker -->|"Page transcription, overview, embeddings"| Gemini["Google Gemini (@google/genai)"]
  Api -->|"Query rewrite, streaming answers, query embed"| Gemini
```

---

## User Needs → Requirements (U1–U6)

| # | User Need | What DocLens Does | Verified By |
| --- | --- | --- | --- |
| U1 | "A wrong answer is worse than no answer, and I need to see where each answer came from." | Answers only from retrieved `<sources>`. Every factual claim carries `[n]` checked by a server-side citation validator. Weak matches trigger `"I couldn't find this in your documents."` Clicking `[n]` opens the source quote and cited PDF page. | `citations.test.ts`, `chat.test.ts`, `eval/run-eval.ts` |
| U2 | "My documents are private. Nobody else should ever see them, or anything taken from them." | Every DB query and retrieval query filters by `userId` from `req.userId`. Cross-user requests return `404`. Files stream only after an ownership check. No document text, questions, answers, or keys are logged. | `isolation.test.ts` |
| U3 | "I often upload a newer version. I can't have answers coming from the old one." | Explicit `DocumentVersion` rows. A new version goes live in one transaction that updates `Document.currentVersionId` and deletes the old version's chunks. Retrieval joins on `currentVersionId`. | `versioning.test.ts` |
| U4 | "My files are long PDFs full of tables, not neat text." | Page-by-page PDF extraction (`pdfjs-dist`). Scanned or table-like pages are extracted with `pdf-lib` and transcribed to GFM tables by Gemini (`application/pdf`). Tables never split mid-row and repeat caption + header rows on split. | `chunker.test.ts`, `eval/run-eval.ts` |
| U5 | "Half my documents were written by other people. I don't always know what's in them." | Auto-generated overview per document (summary, key topics, 5 suggested questions). Document text is wrapped in `<sources>` with closing tags escaped, and Markdown rendering disables HTML, images, and clickable external links. | `edgeCases.test.ts`, `untrusted-notes.md` in eval |
| U6 | "When I delete something, I expect it to be gone." | Hard delete of files, versions, chunks, and overviews. Chat answers citing deleted sources are redacted in the same transaction and citations are scrubbed. Account deletion removes everything and deletes every stored file under `{userId}/`. Orphan files are swept on boot and hourly. | `deletion.test.ts` |

---

## How It Works

### 1. Ingestion (`api/src/ingestion/`)

- **Upload validation:** `multer` writes uploads to a temp file (`MAX_FILE_MB=10`), `file-type` verifies magic bytes for PDF/DOCX, and `.txt`/`.md` files require valid UTF-8 with no null bytes. Files go to a private S3-compatible bucket under `{userId}/{versionId}` (never using user filenames) and start `QUEUED`. (`MAX_DOCS_PER_USER=20`, `MAX_PAGES=50`, `MAX_VISION_PAGES=10`, `VISION_IMAGE_COVERAGE=0.25`, `MAX_CHUNKS_PER_DOC=100`.)
- **Worker & recovery:** An upload creates its version and a `Job` row in one transaction, then sends the job id through BullMQ on Valkey to the separate `worker` container. Postgres is the truth and the queue only delivers: every 15 seconds the worker sends again whatever is due, so losing Valkey loses no job. A worker holds a job for 60 seconds at a time and renews that every 20; if it dies, another one takes the job over, and the old one can no longer write. After three interrupted runs the document fails with `INTERRUPTED`. Waiting for our own storage does not use up attempts. More workers can run side by side (`docker compose up -d --scale worker=2`), and `MAX_ACTIVE_DOCUMENTS` / `MAX_ACTIVE_EXTRAS` cap what they do together. The worker also sweeps orphan files and expired sessions at startup and hourly.
- **Virus scan:** the worker sends each file to ClamAV before anything opens it. An infected file is deleted and its version fails with `FILE_INFECTED`; while the scanner is down, documents wait.
- **Parsing** (PDF and Word files are opened only in a separate process without network, file writes, child processes or API keys, limited to 512 MB and 120 s):
  - **PDF (`parsePdf.ts`):** `pdfjs-dist` (`4.10.38`) extracts text per page and marks headings (`>= 1.25×` median font height). Scanned (`< 20` non-space chars) or table-like pages (`>= 4` multi-gap lines or `> 40%` numeric tokens) are extracted with `pdf-lib` and sent inline as `application/pdf` to Gemini (`PROMPTS.transcribePage`). If Gemini is unavailable the page is rendered to PNG and read by NIM vision instead, and only if both fail does it fall back to the extracted text.
  - **DOCX (`parseDocx.ts`):** `mammoth` → HTML table normalization → `turndown` + `turndown-plugin-gfm` → Markdown tables (`pageStart`/`pageEnd` null).
  - **TXT/MD (`parseText.ts`):** UTF-8 with BOM stripped as page 1.
- **Chunking (`chunker.ts`):** Pure function tracking heading stacks into `sectionPath`. Text chunks target `~500` tokens (`Math.ceil(chars / 4)`) with `~60`-token overlap; tables up to `800` tokens stay whole, or split at row boundaries while repeating the caption, header, and separator rows.
- **Embeddings & Overview:** `gemini-embedding-001` (`outputDimensionality: 1536`, `taskType: RETRIEVAL_DOCUMENT`, L2-normalized) runs in batches of 100 and inserts into `Chunk.embedding` (`vector(1536)`) via tagged `$executeRaw`. Overview JSON (`summary <= 120 words`, `keyTopics <= 8`, `5` suggested questions) is validated with `zod`. It runs as its own job once the document is `READY`; if every attempt fails, the document page offers "Try again".

### 2. Retrieval (`api/src/chat/retrieval.ts`)

- The **only** module permitted to query `Chunk` for answering.
- Runs two tagged `$queryRaw` queries filtered by `c."userId" = ${userId}::uuid`, joined to `Document` on `d."currentVersionId" = c."versionId"`, and optionally filtered to `scopeDocumentIds`:
  1. **Vector search:** top 30 by cosine distance (`embedding <=> queryVec::vector`, using `RETRIEVAL_QUERY` embedding).
  2. **Keyword search:** top 30 by `to_tsvector('simple', c."embedText") @@ websearch_to_tsquery('simple', query)` ordered by `ts_rank_cd`.
- Merges rankings using **Reciprocal Rank Fusion** (`k = 60`), keeping top `RETRIEVAL_TOP_K = 8` chunks with at most 5 per document; slots left empty go to the next best chunks.

### 3. Answering & Citation Validation (`api/src/chat/`)

- If the conversation has prior messages, `rewriteQuery` resolves follow-up pronouns using the last 4 turns before retrieval.
- **Not-found gate:** if no chunks match or `bestSimilarity < MIN_RELEVANCE` (`0.35`) **and** keyword search returned 0 rows, DocLens skips the LLM call and returns `"I couldn't find this in your documents."`
- **Small scope exception (`SMALL_SCOPE_MAX_TOKENS`, default `3000`):** a chat scoped to specific documents or a folder whose current chunks total at most that many tokens sends the whole scope as sources and skips the similarity gate, because questions *about* a document ("who sent this?") score low against its text. The answer prompt (exact not-found reply) and `validateCitations` (no valid citation -> NOT_FOUND) still decide. A library-wide chat gets the same treatment when all of the user's ready documents together fit in that cap (TECH-06 F4); bigger libraries and scopes keep the gate.
- Otherwise `streamAnswer` validates total prompt context (`history + <sources> + <question> <= MAX_CONTEXT_TOKENS` = `6000`) and streams tokens over SSE (`event: token`) through the Next.js `/api` rewrite (`Cache-Control: no-transform`, `res.flushHeaders()`).
- After generation, pure `validateCitations` strips out-of-range `[n]` markers, replaces answers with 0 valid markers with `"I couldn't find this in your documents."`, stores `MessageCitation` snapshots (title, version, pages, 300-char quote), and sends `event: final` so the UI displays the exact validated text.

### 3b. Find all (`F3`, `api/src/chat/findAll.ts`, `findAll.service.ts`)

- Top-k retrieval can silently miss the 9th match of a list question, so a per-message **Find all** toggle in the composer (never automatic) reads every current chunk in scope instead: the same `userId` + current-version + scope filter as retrieval, ordered with the normal RRF-ranked chunks first, then the rest by document and chunk index, up to `FIND_ALL_MAX_CHUNKS` (default `400`).
- Chunks go to the fast model in batches of at most 12 chunks / about 6k tokens, three batches at a time, with the in-request retry and provider fallback. Each returned item must carry a quote that is a verbatim substring of its chunk (else it is dropped, as in watch-outs); duplicates are merged; a batch that still fails is counted as unread, not fatal. The stop button cancels the scan and no further batch starts.
- The kept items become the numbered sources of a normal answer, so the citation validator, number check and supporting text all still run. No items means the exact not-found reply without calling the answer model.
- A **coverage receipt** under the answer says how much was read ("Read 214 of 214 passages in 3 documents. Found 7 items."; over the cap or after failed batches it shows the percent and "The list may be incomplete."). It is saved on `Message.coverage` as counts and document ids only, so it survives a reload. A normal answer to a list-like question ("list all…", "how many…") shows "This list may be incomplete. Search every passage", which re-asks with Find all.
- Limits: one Find all per user at a time (in-memory, single API process), status events carry counts only, never passage text.

### 4. Versions & Deletion (`api/src/documents/`)

- **Version swap & What Changed (`F1`):** Uploading a new version checks for active `QUEUED`/`PROCESSING` versions (`409 VERSION_PROCESSING`) and identical `sha256` hashes (`409 DUPLICATE_VERSION`).
- While v2 processes, retrieval continues serving v1. Right before v2 goes live, ingestion compares v1 and v2 chunks, verifies numeric/wording quotes in pure TypeScript, and saves the differences; a `CHANGE_SUMMARY` job labels them in one fast Gemini JSON call after v2 is live (`NUMBERS` first). Once v2 finishes, a single `prisma.$transaction` updates `Document.currentVersionId`, marks v2 `READY`, marks v1 `SUPERSEDED`, deletes all v1 chunks, and saves `VersionChangeSummary`. Older chat answers citing superseded versions show outdated banners (`Passage changed` / `Passage unchanged`), an orange dot in chat history, `Re-ask on version n`, and side-by-side comparison.
- **Watch-outs scan (`F4`):** A job scans the full document (up to `MAX_PAGES=50` / `200k` chars) in one Gemini JSON call after it is `READY`. Every extracted clause is verified verbatim against extracted text and title numbers are checked via `numberUtils.ts` (unsupported clauses or advice phrasing are dropped; exclusions that limit earlier coverage display `Limits:` when both quotes verify). Stored on `DocumentVersion.watchOuts`, grouped in 6 risk categories (`Not covered`, `Costs and penalties`, `Deadlines`, `Renewals and lock-ins`, `Your obligations`, `Limits and caps`, max 12 shown by default with `Show all`), diffed against prior versions (`New in version n` / `Changed in version n`), clickable to open the proof pane / PDF highlight, and askable in one click (`Ask about this`).
- **Key dates (`F5`, `api/src/dates/`):** After a version goes live, a background job lists renewals, expiries, payments and deadlines. Code reads each date from the quoted text; unclear or relative dates are shown as written and never exported to the `.ics` file.
- Deleting a document (or an old `SUPERSEDED`/`FAILED` version) runs inside one `prisma.$transaction`: any assistant answers that cited it are updated to `_This answer was removed because a source document was deleted._` (`status: REDACTED`), citation snapshots are nulled with `sourceDeleted: true`, DB rows cascade, and disk files are removed after commit.

---

## Decisions & Trade-offs

Full decision log lives in [docs/decisions.md](docs/decisions.md). Key trade-offs:

- **BullMQ delivers, Postgres decides (`TECH-09`):** job state, attempts and results stay in Postgres in the same transactions as the documents, so Valkey needs no backup and a wiped queue refills itself.
- **Exact per-user vector search over HNSW/RLS:** Per-user `userId` scoping in `retrieval.ts` keeps queries tiny and isolated without maintaining ANN indexes or Postgres RLS session state.
- **Dual AI providers with automatic fallback (`TECH-03`):** Google Gemini (`@google/genai`, 1536-dim L2-normalized `embedding`) paired with an OpenAI-compatible fallback (NVIDIA NIM, 2048-dim `embeddingAlt`) for text, embeddings, and PDF vision; either provider takes over when the other is down.
- **`MIN_RELEVANCE=0.35` / `MIN_RELEVANCE_ALT=0.25`:** Validated by the 29-question live eval (`100%` answer accuracy and `100%` not-found precision/recall).
- **`shadcn/ui` primitives over hand-rolled Radix dialogs:** Approved exception in [RULES.md](RULES.md) to keep focus on core RAG logic while keeping accessible focus-trapped dialogs and form controls.

---

## Deliberately Not Built in v1

- **Sharing or teams:** Widens the single-owner privacy boundary.
- **OAuth, email verification, or password reset:** Requires email infrastructure and slows reviewer onboarding.
- **XLSX / PPTX / standalone images / handwriting:** Each format requires its own parser pipeline.
- **General-knowledge answers:** Directly contradicts U1 ("wrong answer is worse than no answer").
- **Whole-document "summarize everything" queries:** Requires map-reduce/full-context architecture instead of top-k RAG.
- **Self-hosted models:** Operational overhead and lower extraction/table transcription quality.

---

## Known Risks

1. The model can cite a real passage and still misread a detail — deterministic number/calculation verification badges, supporting-text extraction, and exact PDF page-layer highlighting let users verify every figure directly.
2. Complex tables (merged cells, charts, multi-page tables) and LLM transcription of numbers can still contain errors.
3. Prompt injection defense (`<sources>`/`<question>` isolation, `skipHtml`, stripped links/images, server citation checks) reduces risk but does not eliminate all semantic manipulation.
4. Document text is sent to Google Gemini APIs under provider retention terms; deleting a document in DocLens cannot delete provider-side logs.
5. Database/volume backups retain deleted bytes until rotated; v1 has no application-level encryption at rest.
6. Exact `pgvector` scan per user is fast today, but would need an ANN index past roughly 50k chunks per user.
7. Top-k retrieval (`RETRIEVAL_TOP_K=8`) cannot exhaustively answer global aggregation questions spanning hundreds of pages. Find all (F3) reads everything in scope up to `FIND_ALL_MAX_CHUNKS` and prints a coverage receipt; it can still miss an item the fast model does not extract, or a batch that fails, and says so only for the failures and the cap.

---

## Tests & Evaluation

### Integration & Unit Tests (`api`)

Start the throwaway storage and Valkey first (nothing in them is kept): `docker compose -f docker-compose.test.yml up -d --wait`. The tests bring their own stand-in for the virus scanner; to run the worker outside Docker, add `--profile scan`.

Also requires Postgres with `pgvector` reachable at `TEST_DATABASE_URL` (e.g., `postgresql://doclens:doclens@localhost:5434/doclens_test` with migrations applied):

```bash
cd api
npm run typecheck && npm test
```

Current suite: **59 test files, 609 tests passing** (unit + Postgres integration tests covering auth, upload, chunker, ingestion, retrieval, citations, chat/steps/SSE, folders, limits, isolation, versioning, deletion, edge cases, F1/F2/F3/F4, and TECH-03–TECH-06).

Web typecheck:

```bash
cd web
npm run typecheck
```

### Live Black-Box Eval (`eval/run-eval.ts`)

With `docker compose up --build` running and `GEMINI_API_KEY` set in `.env`:

```bash
./api/node_modules/.bin/tsx eval/run-eval.ts
```

Observed results from [eval/results.md](eval/results.md) (29 questions across PDF tables, multi-page PDFs, DOCX tables, Markdown, cross-document queries, 5 unanswerable queries, 1 prompt injection, 1 cited calculation, 3 follow-ups, and a live v1→v2 swap):

| Metric | Score | Count |
| --- | --- | --- |
| Answer accuracy | 100.0% | 23/23 |
| Not-found precision | 100.0% | 6/6 |
| Not-found recall | 100.0% | 6/6 |
| Citation correctness | 100.0% | 23/23 |
| F1 v2 number changes | 100.0% | 3/3 |
| F4 watch-out recall | 100.0% | 11/11 |
| F3 Find all list recall (5 expected items, all cited) | 100.0% | 5/5 |
| F3 Find all questions passing (list, list, not-found; receipt checked) | 100.0% | 3/3 |

The Find all questions (30–33) are scored apart from the 29 above so those metrics stay comparable. The over-cap receipt cannot be exercised with the default cap of 400 (the eval library has 21 passages), so Q33 is skipped unless the API runs with a lowered `FIND_ALL_MAX_CHUNKS` and the eval is told the same number: `FIND_ALL_MAX_CHUNKS=10 docker compose up -d api`, then `EVAL_FIND_ALL_CAP=10 EVAL_RESULTS_FILE=results-f3-overcap.md ./api/node_modules/.bin/tsx eval/run-eval.ts` (committed as [eval/results-f3-overcap.md](eval/results-f3-overcap.md): "Read 10 of 21 passages (48%) in 6 documents. ... The list may be incomplete.").

---

## Switching AI providers

By default, all operations run on Google Gemini (`LLM_PROVIDER_*=gemini`). To offload text LLM operations (`answer`, `overview`, `watch-outs`, `rewrite`, `version diffs`) to an OpenAI-compatible endpoint such as NVIDIA NIM while keeping Gemini for inline PDF page transcription (`LLM_MODEL_TRANSCRIBE`), set these variables in `.env`:

```env
GEMINI_API_KEY=your-gemini-key

LLM_PROVIDER_ANSWER=openai
LLM_PROVIDER_FAST=openai
LLM_PROVIDER_REWRITE=openai
OPENAI_BASE_URL=https://integrate.api.nvidia.com/v1
OPENAI_API_KEY=your-openai-compatible-key

LLM_MODEL_TRANSCRIBE=gemini-3.1-flash-lite
LLM_MODEL_ANSWER=nvidia/nemotron-3-nano-omni-30b-a3b-reasoning
LLM_MODEL_FAST=thinkingmachines/inkling-2-mini
LLM_MODEL_REWRITE=nvidia/nemotron-3-nano-omni-30b-a3b-reasoning
```

> Free NVIDIA NIM endpoints are for development and testing only (NVIDIA API Trial terms) — test with sample documents only.

### Provider fallback (TECH-03)

One provider being down (suspended key, quota, outage) does not stop uploads or chat. The other provider takes over.

- **Text:** set `LLM_FALLBACK_MODEL_ANSWER`, `LLM_FALLBACK_MODEL_FAST` and `LLM_FALLBACK_MODEL_REWRITE` to a model on the *other* provider (examples in `.env.example`). A failing call (401/403/404/429/5xx/timeout/empty output) runs once on the fallback, and the failed provider is skipped for 60 s (10 min for auth or quota errors). A streamed answer only falls back before its first token. Empty value, or a missing key for the other provider, turns the fallback off for that role.
- **Embeddings:** vectors from different models cannot be compared, so every chunk stores two: `embedding` (Gemini, 1536 dims) and `embeddingAlt` (`EMBEDDING_ALT_MODEL` on the OpenAI-compatible endpoint, 2048 dims, off when `OPENAI_API_KEY` is empty). A question searches the column of whichever provider embedded it (`EMBEDDING_PRIMARY` picks the first try), with its own not-found threshold (`MIN_RELEVANCE` / `MIN_RELEVANCE_ALT`). If both are down, search falls back to keywords only.
- **Backfill:** a version uploaded while one provider was down finishes `READY` and an `EMBED_BACKFILL` job fills the missing column. On every API start, documents with a missing column get a job too, so existing documents gain the new vectors with no re-upload.
- **PDF vision:** scanned and table pages go to Gemini as a single-page PDF. If Gemini fails or is marked down, the page is rendered to a PNG (`@napi-rs/canvas`, long side 1600 px, in memory only, one page at a time) and read by `LLM_MODEL_VISION_FALLBACK` (default `nvidia/nemotron-3.5-super-vl-120b-a12b`, empty turns it off). If both fail, the page keeps its extracted text layer. `parseStats.visionProviders` records how many pages each provider read.

---

## AI Workflow & Setup

- [REQUIREMENTS.md](REQUIREMENTS.md) — product specification and acceptance criteria
- [RULES.md](RULES.md) — strict engineering, security, and git rules
- [CLAUDE.md](CLAUDE.md) & [GEMINI.md](GEMINI.md) — agent entry instructions
- [docs/decisions.md](docs/decisions.md) — architecture & tuning decisions
- [docs/ai-log.md](docs/ai-log.md) — real mistakes caught during build/testing and how they were fixed

---

## Demo Recording Checklist (≤ 5 min)

1. Sign up at `/signup` on `http://localhost:3000`.
2. Upload a PDF with tables (e.g. `eval/docs/benefits-handbook.pdf`); watch status transition to `Ready`.
3. Open the document detail view to inspect the generated overview, suggested questions, and **Watch-outs** fine-print scan (`Not covered`, `Costs and penalties`, `Deadlines`); click a watch-out quote to highlight the cited PDF page or click `Ask about this`.
4. Ask a table question in `/chat` (e.g., annual leave days); click the `[1]` citation chip and open the PDF at the cited page.
5. Upload `eval/docs/v2/benefits-handbook.pdf` as v2; open `What changed` to see numeric diffs (`15 days → 20 days`, `$1,200 → $1,500`, `$75 → $90`) and affected chat answers, then click `Re-ask on version 2` + `Compare` in chat to verify side-by-side changes.
6. Ask an unanswerable question and show `"I couldn't find this in your documents."`
7. Delete the document and show the citing chat answer is redacted.
8. Close with: _"DocLens refuses rather than guesses. An answer is only shown if every claim cites a passage from the current version, checked on the server."_
