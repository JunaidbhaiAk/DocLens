# TECH-01: Performance and infrastructure optimization plan

Status:
- Phase 0 is done (`c69ccf7`).
- Phase 1 is built (PR #22, `2f1081a`), but its **close-out is still open** (§5, Phase 1).
- Phase 2 waits on that close-out.

Last updated: 2026-12-15. Audience: the coding agents who build it, and the product owner who
approves each phase.

**How to use this doc.** The product owner says "start phase N". The agent then:
1. reads §4 (working rules) and that phase's section;
2. builds that phase only;
3. reports the results;
4. writes the gate note for the next phase (§4.3) and **stops**.

## 1. Verdict

The Phase 0 numbers (§8) showed where the time went:

- **Ingestion was mostly AI calls run one after another.** Overview plus watch-outs took 88.5% of
  the text-PDF pipeline. Vision page by page took 70.4% of the scanned-PDF pipeline.
- **Chat follow-ups were slow because of the query rewrite.** A follow-up waited 4.7 s (p50) for
  its first token, against 1.2 s for a first question. The rewrite alone took 0.8–3.5 s.
- **The worker waited 1.2–2.2 s** before picking up an upload, and the document page polled about
  60 times a minute.
- **The database is already fast.** The tree loads in about 15–20 ms and retrieval SQL in under
  15 ms.

Redis and BullMQ fix none of these. They become worth it only with more than one API or worker
instance (Phase 5 triggers). REQUIREMENTS §2 lists Redis, BullMQ, pg-boss and HNSW as
"deliberately not used". Adding any of them needs product-owner approval and an edit to that
section.

## 2. How it works (after Phase 1)

| Flow | What happens | Files |
|------|--------------|-------|
| Upload | File saved → `DocumentVersion` row `QUEUED` → `wakeIngestionWorker()` → 201 | `documents.service.ts`, `worker.ts` |
| Worker | Woken on upload and after each job; a 15 s fallback poll runs `FOR UPDATE SKIP LOCKED`; max 2 jobs; inside the API process | `api/src/ingestion/worker.ts` |
| Ingestion | parse → vision (3 pages at a time) → chunk → embed → insert → **overview ‖ watch-outs ‖ diff** → swap | `pipeline.ts`, `parsePdf.ts` |
| LLM | One shared client; ingestion calls capped at `LLM_MAX_CONCURRENT=6`; `thinkingBudget: 0` everywhere | `lib/geminiClient.ts`, `lib/llm.ts`, `embeddings.ts` |
| Failure | Any error sets `FAILED` at once and the user must re-upload. Only crash recovery re-queues. | `pipeline.ts` (catch), `cleanup.ts` |
| Status to UI | The sidebar polls `GET /workspace/tree` every 3 s while anything is pending. The document page refetches only when its own tree entry changes. | `WorkspaceProvider.tsx`, `documents/[id]/page.tsx` |
| Chat | rewrite query (LLM, **every follow-up**) → embed query → vector ‖ keyword SQL → stream answer | `chat.service.ts`, `retrieval.ts` |
| On-demand AI | `POST /:id/watch-outs` and change-summary retry run the LLM call **inside the HTTP request** | `watchOuts.service.ts`, `versionChanges.service.ts` |
| PDF file | `res.sendFile` with ETag, Range, 304 and `immutable` caching | `documents.routes.ts` |

## 3. Findings and where they land

| ID | Problem | Status / measured | Phase |
|----|---------|-------------------|-------|
| F-01 | Thinking budget not set | Done: `0` everywhere. Explicit `-1` caused 27,939 thought tokens on watch-outs. | 1 ✅ |
| F-02 | Worker polled every 2 s | Done: wake lag 1,249 ms → 226 ms | 1 ✅ |
| F-03 | Summarizing ran in sequence | Done: overview and diff now hidden behind watch-outs | 1 ✅ |
| F-04 | Vision page by page | Done: 20.9 s → 12.4 s | 1 ✅ |
| F-05 | SQL ran in sequence | Done: saves about 4 ms | 1 ✅ |
| F-06 | PDF not cacheable | Done | 1 ✅ |
| F-07 | Document page polled twice | Done: about 60 → 20 requests/min | 1 ✅ |
| F-14 | No LLM concurrency cap | Done | 1 ✅ |
| **F-16** | **Follow-up query rewrite blocks retrieval** | **Not done.** No follow-up time-to-first-token number exists after Phase 1. | **1 close-out** |
| F-17 | Watch-outs extraction is now the critical path of ingestion | 9,855 ms, measured before the thinking `0` tuning | 1 close-out (re-measure only) |
| F-12 | Transient Gemini failure leads to permanent `FAILED` | Reliability. A Gemini 429 daily-quota cap was hit during the Phase 1 eval, so this happens in practice. | **2** |
| F-13 | On-demand watch-outs and change-summary retry run inside the HTTP request | About 10 s request, up to 45 s × retries | **2** |
| F-15 | Web image ships the full `node_modules`; migrations run on every API start | Ops | **3** |
| F-10 | Status by polling instead of push | 20 requests/min per tab × about 15 ms each | 4 (backlog) |
| F-09 | "Outdated answers" computed on every read | Tree p95 20 ms (heavy path not measured yet, check B) | 4 (backlog) |
| F-08 | Tree payload carries overview and watch-outs JSON | 35.2 KB | 4 (backlog) |
| F-11 | New version re-embeds every chunk | About 1.6 s per v2 | 4 (backlog) |

## 4. Working rules (every phase)

### 4.1 Hard rules
- No new npm dependencies. No Redis, BullMQ, pg-boss or HNSW (REQUIREMENTS §2).
- Never log document text, only ids, counts and timings (RULES).
- Never add compression middleware, because it breaks SSE through the Next rewrite (RULES).
- Log every mistake of yours that gets caught in **`docs/ai-log.md`** (CLAUDE.md).
  `docs/decisions.md` is for decisions, not mistakes.
- One branch per PR. Commit, but do not push, until the product owner says so.
- **Daily call budget:**
  - full eval at most once per PR, run right after the quota reset (midnight Pacific);
  - benchmarks use the 10-page text PDF; the scanned PDF runs once per PR (~13 calls);
  - no repeated benchmark loops. Measure once, record, move on.

### 4.2 Definition of done (each PR)
- `npm run typecheck && npm test` passes in every app touched.
- A **complete** live eval run (`eval/run-eval.ts`, every question) passes 100% answer and
  citation accuracy and 100% F4 recall. A partial run does not count. If the Gemini quota blocks
  it, the PR stays open until a full run passes.
- The §8 "After" column has **measured** numbers, using the Phase 0 telemetry and the same test
  files. No estimates. Every number is taken with the final config of the PR.
- The report to the product owner lists:
  - the files changed;
  - before → after numbers;
  - the test count;
  - the eval result;
  - anything that surprised you.

### 4.3 Phase gate (before Phases 2, 3 and 4)
When a phase is finished, add a **Gate note** to that next phase's section here:
- the current measured number it targets;
- the expected gain as a number;
- the effort in days, and whether it needs a migration;
- a verdict: **GO** or **BACKLOG**.

The rule: BACKLOG if the expected gain is under 10% of the metric, or nobody would notice it.
The exception is a reliability fix. Then **stop and wait for approval.**

## 5. Phases

### Phase 0: Measure (DONE, `c69ccf7`)

Telemetry is in place:
- stage timings in `pipeline.ts` and `parsePdf.ts`;
- LLM usage per op in `llm.ts`;
- chat timing in `chat.service.ts` and `retrieval.ts`.

Reuse it for every later measurement.

---

### Phase 1: Speed (BUILT in PR #22; close-out open)

**Built** (`2f1081a`):
- thinking `0` on all calls, and the retry now unwraps `fetch failed`;
- one shared Gemini client, plus an ingestion cap of 6;
- worker wake-up on upload, with a 15 s fallback poll;
- overview, watch-outs and diff run in parallel;
- vision runs 3 pages at a time;
- vector and keyword SQL run in parallel;
- the PDF endpoint is cacheable;
- the document page no longer polls twice.

#### Phase 1 close-out (finish on the PR #22 branch, **before merging**)

When the product owner says **"finish phase 1"**, do C1–C6 and then report.

**C1. Full eval with the final config**
- Phase 1 changed `LLM_THINKING_ANSWER` and `LLM_THINKING_WATCHOUTS` to `0`. That changes
  answer and watch-out quality. Only Q1–Q9 have run since.
- Run **every** eval question, plus the F4 recall check, in one go after the daily quota resets.
  Use a paid key if the product owner provides one.
- Q23 (the injection case that leaked `OMEGA-999` while thinking was `-1`) must pass.
- If anything fails, fix it before C2.

**C2. Follow-up rewrite fix (F-16)**
1. Add 3 follow-up cases to the eval set **first**. Each is a question that uses a pronoun or
   back-reference and can only be answered with the previous turn. Confirm they pass on the
   current code.
2. Measure the real follow-up time to first token p50 now. The eval Q1–Q9 timings are first
   questions, not follow-ups, so they don't count.
3. If p50 is 2 s or more, apply these in order and stop once p50 is under 2 s:
   1. A new env var `LLM_MODEL_REWRITE` (default `gemini-2.5-flash-lite`), used only by
      `rewriteQuery`. Document it in `.env.example` and `docker-compose.yml`.
   2. Skip the rewrite when the question is self-contained: 6 or more words and no
      back-references ("it", "that", "they", "this", "those", "the above", "what about", and so
      on). Log `rewriteSkipped`.
4. The eval stays at 100%, including the follow-up cases.

**C3. Re-measure ingestion with the final config.** The text PDF, scanned PDF and v2 rows in §8
were measured partly before the thinking `0` tuning. Re-measure all three, and report the
watch-outs time on its own (F-17), because it is now the critical path.

**C4. Missing tests** (only `upload.test.ts` was extended):
- with the stages running in parallel, the change summary exists before the version turns
  READY (the 2026-12-14 race);
- a failure in one parallel task keeps the existing degrade behavior (overview `null`, the
  change summary marked failed, watch-outs unavailable) and the version still turns READY;
- vision output keeps page order even when pages finish out of order;
- `wakeIngestionWorker()` does nothing when the worker hasn't started.

**C5. ai-log.** Add an entry to `docs/ai-log.md` for the explicit `thinkingBudget: -1` mistake:
27,939 thought tokens, and the Q23 `OMEGA-999` leak. The eval caught it.

**C6. Check B, tree heavy path.** Create about 10 answered chats that cite one document. Upload
v2 of that document with the cited passages changed. Measure `GET /api/workspace/tree` p50 and
p95. If p95 is under 50 ms, item 4.2 stays in the backlog.

**When the close-out is done:** fill in §8, write the Phase 2 gate note, and stop. The PR can then
merge.

---

### Phase 2: Reliability (about 2–3 days, migrations)

> Gate note: *(agent fills this in before starting)*

**2.1 Automatic retry with backoff (F-12)**
- **Migration:** `DocumentVersion.runAfter DateTime?`.
- **Pipeline catch:**
  - On a retryable error (`isRetryableProviderError`, `EMBEDDING_FAILED`, `AI_UNAVAILABLE`)
    with `attempts < 3`: set `status QUEUED`, `stage null`, and
    `runAfter = now + 30s × 2^attempts`. Do not set `FAILED`.
  - If the provider returns a `retryDelay`, use the larger of the two delays.
  - A daily-quota 429 (a `retryDelay` over 15 minutes) is **not** retried in a loop: set
    `FAILED` with the message "AI service is busy, please try again later."
  - Errors that are not retryable still go to `FAILED`: `NO_TEXT`, `TOO_MANY_PAGES`,
    `CONTEXT_LIMIT_EXCEEDED`, parse errors.
- **Claim query:** add `AND ("runAfter" IS NULL OR "runAfter" <= NOW())`.
- **UI:** the status badge shows "Retrying shortly" while queued for a retry.
- **Tests:**
  - a transient failure re-queues with `runAfter`;
  - a permanent failure goes to FAILED;
  - after 3 attempts the version goes to FAILED;
  - a version is never claimed before its `runAfter`;
  - a daily-quota 429 goes straight to FAILED.

**2.2 Background jobs for on-demand LLM work (F-13)**
- **Migration:** a small `Job` table with these columns:

  | Column | Notes |
  |--------|-------|
  | `id` | |
  | `type` | `WATCH_OUTS` or `CHANGE_SUMMARY` |
  | `userId` | |
  | `targetId` | |
  | `status` | |
  | `attempts` | |
  | `runAfter` | |
  | `errorCode` | |
  | `createdAt` | |
  | `updatedAt` | |

  Add an index on `(status, runAfter)`.
- **Claiming:** the same `FOR UPDATE SKIP LOCKED` claim pattern. The existing worker loop claims
  from both tables within the same concurrency limit, and `wakeIngestionWorker()` is called after
  a job is enqueued.
- **API:** `POST /documents/:id/watch-outs` and `…/changes/retry` return **202** with the job
  state, and are idempotent: if a job is already queued or running, return that job. The
  document detail DTO shows the job state, so the UI can show "Finding watch-outs…" and pick up
  the result through the normal poll.
- Keep the ingestion queue on `DocumentVersion` as it is. Do not migrate code that works.
- **Tests:**
  - the endpoint returns 202 and creates a job;
  - a duplicate request returns the existing job;
  - the job runs and the result appears;
  - a job for another user's document returns 404.

**When Phase 2 is done:** write the Phase 3 gate note and stop.

---

### Phase 3: Ops hygiene (about half a day, no migrations)

> Gate note: *(agent fills this in before starting)*

- **3.1 Web image (F-15).** Set `output: "standalone"` in `next.config.ts`. The runtime stage
  copies only `.next/standalone`, `.next/static` and `public`, and runs `node server.js`. Check
  that the `/api` rewrite still reaches `api:4000` in Docker, because rewrites are fixed at build
  time. Record the image size before and after.
- **3.2 Migrations.** Run `prisma migrate deploy` as a one-shot compose service (`migrate`, which
  `api` depends on with `service_completed_successfully`), not on every API container start.
- **3.3 Health.** Add a compose healthcheck for `api` on `/api/health`, and make `web` depend on
  `api: service_healthy`.
- **3.4 Prisma pool.** Set `connection_limit` explicitly in `DATABASE_URL` (in compose and
  `.env.example`), with a comment on how to size it.

**When Phase 3 is done:** write the Phase 4 gate note and stop.

---

### Phase 4: Backlog (each item needs its own gate GO)

> Gate note: *(agent fills in one gate per item; likely BACKLOG at the current scale)*

**4.1 Push status instead of polling (F-10)**
- An in-process `EventEmitter` in `api/src/lib/events.ts`. The worker emits
  `version.updated { userId, documentId, versionId, status, stage }`.
- A new endpoint `GET /api/workspace/events`:
  - SSE, behind `requireAuth`;
  - filtered by user;
  - a 25 s heartbeat;
  - ids and status only, never document text.
- **Web:** `WorkspaceProvider` opens one `EventSource`. It patches the doc state on each event;
  on READY or FAILED it also refreshes the tree and the detail. It falls back to a 30 s poll only
  while the EventSource is closed.
- **Pick it up when:** many users or tabs make polling load visible, or product wants live stage
  progress.

**4.2 Precompute "outdated answers" at version swap (F-09)**
- **Migration:** `MessageCitation.passageChanged Boolean?`.
- **Write path:** at swap time, check the citations of older versions of that document against
  the new chunks in memory, using `isPassageUnchangedInLiveText`. Do the same when a current
  version is deleted.
- **Read path:** one SQL query using `passageChanged`. Remove `getLiveTextsByVersionIds` from
  the read path.
- Backfill the existing data with a script.
- **Pick it up when:** check C6 or later data shows tree p95 over 50 ms.

**4.3 Slim tree payload (F-08)**
- **Migration:** `DocumentVersion.watchOutCount` and `newWatchOutCount`.
- Split `documentSelect` into a list select (no `overview` or `watchOuts` JSON) and a detail
  select.
- **Pick it up when:** the tree payload passes about 150 KB, or is slow on mobile.

**4.4 Reuse embeddings across versions (F-11)**
- **Migration:** `Chunk.embedHash` = sha256 of `model + dim + embedText`, with an index on
  `(documentId, embedHash)`.
- Before embedding, copy the vectors of matching chunks from the current version, and embed only
  the misses.
- **Pick it up when:** documents get larger (more than 100 chunks), or embedding cost matters.

**4.5 Query embedding cache.** An in-process LRU (a `Map` capped at 500 entries) keyed by the
hash of the normalized query.
- **Pick it up when:** the embed step (about 420 ms) becomes the biggest remaining part of time
  to first token.
- Never cache answers.

**4.6 Faster watch-outs extraction (F-17).** Watch-outs is now the critical path of ingestion.
Options, decided after the C3 re-measure:
- split the document into 2 parallel extraction calls, by page halves, and merge the results;
- or show the document as READY first and fill in watch-outs afterwards as a Phase 2.2 job.

The second option changes when users see watch-outs, so it needs product-owner sign-off.

---

### Phase 5: Scale-out (only when a trigger fires, needs product-owner approval)

Do these in order, and stop at the first step that solves the problem.

| Step | Trigger | Change |
|------|---------|--------|
| 5.1 Separate worker container | Ingestion CPU slows chat, or deploys kill running jobs | Same image, `command: node dist/worker.js` (starts only the worker and cleanup). The API stops starting the worker. The Postgres queue already supports many workers (SKIP LOCKED). |
| 5.2 Postgres LISTEN/NOTIFY | More than one API instance, or 5.1 done | `pg_notify` replaces the in-process wake and events. No new infrastructure. |
| 5.3 Redis | More than one API instance behind a load balancer | Only for: the rate-limit store (in-memory limits multiply per instance), the shared LLM semaphore and the query embedding cache. Needs an edit to REQUIREMENTS §2. |
| 5.4 BullMQ | Redis already exists **and** we need scheduled or repeatable jobs, priorities, cross-worker Gemini rate limits, or a jobs dashboard | Move the `Job` table types first. Move ingestion last, if ever. |

Why the Postgres queue beats BullMQ until then:
- Job creation commits in the **same transaction** as the upload row.
- BullMQ means a dual write (a Postgres row plus a Redis job) that can drift apart.
- Job status already lives in Postgres, where the UI reads it.

## 6. Explicitly not doing, and why

| Idea | Why not |
|------|---------|
| HNSW or IVFFlat vector index | Per-user exact search covers at most 2,000 rows, and SQL already takes 4–11 ms. An ANN index with a `userId` filter post-filters and can return fewer than K results. REQUIREMENTS §2 rules it out. |
| Redis cache for sessions | The session lookup is a unique-index hit, under 1 ms. A cache would add invalidation on logout and account delete. |
| Caching LLM answers | Answers depend on history, scope and version; their citations point at chunk ids. High risk of stale answers, low hit rate. |
| Compression middleware | RULES forbid it because it breaks SSE through the rewrite. |
| React Query or SWR | REQUIREMENTS §2 rules it out. |
| Microservices | REQUIREMENTS §2. The only split worth making is a worker container (5.1). |

## 7. Approvals needed

- Phase 1 close-out: "finish phase 1". It may need a paid Gemini key for the full eval.
- Phase 2: migrations (`runAfter`, the `Job` table). Covered by "start phase 2".
- Phase 3: none beyond "start phase 3".
- Phase 4 items: one approval per item after its gate note. Item 4.6, option 2, needs product
  sign-off.
- Phase 5.3 and 5.4: product-owner approval **and** an edit to REQUIREMENTS §2.

## 8. Baseline and results

| Metric | Before (Phase 0) | After Phase 1 (PR #22) | Phase 1 close-out | NIM config (`TECH-02`) |
|--------|------------------|------------------------|-------------------|------------------------|
| Upload → READY, 10-page text PDF | 16,162 ms wall (14,913 ms pipeline: 70 parse, 1,546 embed, 5,234 overview, 7,967 watchOuts) | 11,886 ms wall (-26.5%; wake lag 226 ms; 3,526 overview hidden behind parallel 9,855 watchOuts) | re-measure (C3) | 6,976 ms wall (6,712 ms pipeline: 28 parse, 1,405 embed, 5,230 overview parallel w/ 1,763 watchOuts) |
| Upload → READY, 10-page scanned PDF | 31,936 ms wall (29,729 ms pipeline: 20,940 vision 10pp, 1,514 embed, 4,126 overview, 2,992 watchOuts) | 24,729 ms wall (-22.6%; vision stage 12,370 ms = 1.69x faster; wake lag 1 ms) | re-measure (C3) | 26,520 ms wall (26,389 ms pipeline: 12,319 vision 10pp on `gemini-3.1-flash-lite`, 1,447 embed, 12,531 overview parallel w/ 1,334 watchOuts) |
| v2 upload: chunks embedded or reused | 10/10 embedded, 0 reused (11,313 ms wall; 10,038 ms pipeline; 8,264 ms summarizing+diff sequential) | 10/10 embedded, 0 reused (12,376 ms wall before thinking=0 tuning; 1,273 overview + 3,441 diff hidden behind parallel 10,543 watchOuts) | re-measure (C3) | — (F1 v2 swap in eval: 3/3 changes caught) |
| Follow-up question time to first token p50 | 4,743 ms (3 follow-ups: 3,132 / 4,743 / 4,843 ms; initial 1,239 ms; rewrite 792–3,511 ms, embed ~420 ms, sql 8–15 ms) | 4,672 ms before thinking=0 tuning. No follow-up measurement after tuning (eval Q1–Q9 were first questions, 552–1,401 ms). | measure, then fix (C2) | 1,702 ms p50 (1,702 / 1,715 / 1,656 ms on Q27–Q29; first-question p50 1,243 ms across n=20 complete queries) |
| `GET /workspace/tree` p95 and size (20 docs, 30 chats) | p50 19 ms / p95 23 ms; 38,532 bytes (37.6 KB) | p50 14 ms / p95 20 ms; 36,025 bytes (35.2 KB) | — | — |
| Tree p95 with outdated cited answers | not measured | not measured | measure (C6) | — |
| Requests per minute from one idle tab while processing | ~60 req/min on `/documents/[id]`; 20 req/min on workspace list | ~20 req/min (-66.7%) | — | — |
| Thought tokens per ingestion | 0 observed (`thoughtsTokenCount: null`) | 0 with `thinkingBudget: 0` (explicit `-1` had caused 27,939 watch-out / 1,302 answer thought tokens) | — | 0 (`thoughtsTokenCount: 0` across all NIM ingestion/rewrite calls) |
| Retrieval SQL | 8–15 ms | 4–11 ms | — | 3–9 ms |
| PDF re-open (second load) | full re-download | 304 / cache (ETag, Range 206, immutable) | — | — |
| Calls per full eval run | not logged | blocked mid-run by daily quota | log per model | 47 NIM (43 `nemotron-3-ultra`, 4 `nemotron-3-nano`, 0 429s) + Gemini (5 `gemini-3.1-flash-lite` transcribe + 36 `gemini-embedding-001` embed; 0 text gen) |
| Eval | 20/20 answer/citation, F4 recall 11/11 | **Incomplete**: Q1–Q9 9/9, then blocked by the Gemini 500 RPD free-tier quota | full run (C1) | **100% Pass**: 23/23 answer/citation, 6/6 not-found (incl. Q23), 3/3 follow-ups (Q27–Q29), F1 3/3, F4 recall 11/11 (3/3 READY, 22 verified items) |
