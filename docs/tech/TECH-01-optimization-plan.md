# TECH-01: Performance and infrastructure optimization plan

Status: plan only, nothing built. Date: 2026-12-15.
Audience: the coding agents who will build it, and the product owner who approves the scope.

## 1. Verdict in one paragraph

Redis and BullMQ are not the bottleneck today. The app is one API process with a single
Postgres. A user can hold at most 20 docs × 100 chunks. Where the real time goes:

- Gemini runs with "thinking" switched on for every call.
- Each ingestion runs its slow steps one after another.
- The workspace tree is fetched every 3 seconds with a heavy payload. That payload does a
  full-text comparison of every cited answer on each request.
- The document page polls twice.
- PDFs are re-downloaded on every open.

Phases 1–4 fix all of that with **zero new dependencies and zero new infrastructure**.

Redis and BullMQ become worth it only when we run more than one API or worker instance (see the
triggers in Phase 5). REQUIREMENTS §2 explicitly lists Redis, BullMQ, pg-boss and HNSW as
"deliberately not used". Adding any of them needs that section changed first.

## 2. How it works today

| Flow | What happens | Files |
|------|--------------|-------|
| Upload | File saved → `DocumentVersion` row `QUEUED` → 201 returned | `api/src/documents/documents.service.ts` |
| Worker pick-up | `setInterval` every **2s** runs `UPDATE … FOR UPDATE SKIP LOCKED`, max 2 jobs at once, inside the API process | `api/src/ingestion/worker.ts:5-6` |
| Ingestion | parse → (vision pages **one by one**) → chunk → embed → insert → overview → watch-outs → version diff → swap, **all in sequence** | `api/src/ingestion/pipeline.ts:140-215`, `parsePdf.ts:230-245` |
| Failure | Any error sets `FAILED` at once; the user must re-upload. Only crash recovery re-queues. | `pipeline.ts:258-280`, `cleanup.ts` |
| Status to UI | Sidebar polls `GET /workspace/tree` every **3s** while anything is pending. The document page *also* polls `GET /documents/:id` every **3s**, and refetches again on every tree change. | `WorkspaceProvider.tsx:200-206`, `documents/[id]/page.tsx:96-108` |
| Tree endpoint | Loads every doc with full `overview` + `watchOuts` JSON, counts citations, then runs the "outdated answers" check. That check loads **the full chunk text of every cited current version** and does string matching. | `folders.service.ts:110-150`, `outdatedAnswers.ts:100,163-229` |
| Chat | rewrite query (LLM) → embed query → vector SQL → keyword SQL (**in sequence**) → stream answer | `chat.service.ts`, `retrieval.ts:36-90` |
| LLM | New `GoogleGenAI` client per call; no `thinkingConfig`, so gemini-2.5-flash uses dynamic thinking on **every** call, even query rewrites and JSON extraction | `api/src/lib/llm.ts`, `embeddings.ts` |
| PDF file | Manual `createReadStream().pipe(res)`; no `ETag`, no `Range`, no `Cache-Control`. The browser re-downloads the PDF each time the source panel opens. | `documents.routes.ts:41-61` |
| Rate limits | `express-rate-limit` in-memory store, per process | `middleware/rateLimits.ts` |

## 3. Findings, ranked by value for effort

| ID | Problem | Impact | Effort |
|----|---------|--------|--------|
| F-01 | Thinking on for rewrite, overview, change titles, transcription | Seconds added to every follow-up question's time-to-first-token and every ingestion; extra token cost | S |
| F-02 | Worker waits up to 2s to notice a new upload | Up to 2s dead time per upload | S |
| F-03 | Overview, watch-outs and diff run in sequence | The summarizing stage takes roughly the sum of the three LLM calls instead of the longest one | S |
| F-04 | Vision pages are transcribed one at a time | A 10-page scanned PDF takes 10 × (3–30s) | S |
| F-05 | Vector and keyword retrieval SQL run in sequence | One extra DB round trip per question | S |
| F-06 | PDF endpoint has no caching or Range support | Full re-download on every open; no progressive loading | S |
| F-07 | Document page polls twice (own poll plus refetch on every tree change) | About 3 requests every 3s per open tab while processing | S |
| F-08 | Tree payload carries all overview and watch-outs JSON | Large JSON every 3s; the UI needs only counts | M |
| F-09 | "Outdated answers" computed on every read by loading the full text of cited documents | The heaviest query in the app, run on every tree poll and chat list | M |
| F-10 | Polling for status (UI) and for jobs (worker) | Wasted requests, up to 3s UI lag | M |
| F-11 | New version re-embeds every chunk, even unchanged ones | Embedding cost and time scale with the whole document, not the diff | M |
| F-12 | Transient Gemini failure leads to permanent `FAILED` | User has to re-upload for a 503 blip | M |
| F-13 | `POST /:id/watch-outs` and change-summary retry run LLM work inside the HTTP request (45s timeout × retries) | Proxy timeouts, a hung UI, no recovery | M |
| F-14 | Ingestion LLM calls have no global concurrency cap | Once F-03 and F-04 add parallel calls, 2 jobs × N calls can hit Gemini RPM limits | S |
| F-15 | Web image ships the full `node_modules`; no `output: "standalone"` | Large image, slow deploy | S |

## 4. Phases

Each item says **what**, **how**, and **how to verify**. Every phase must pass
`npm run typecheck && npm test` in each app it touches. Ingestion and LLM changes must also pass
the eval script with no score drop.

### Phase 0: Measure first (half a day)

No optimization lands without a before and after number.

1. **Stage timings.** In `pipeline.ts`, log `durationMs` per stage (`parsing`, `vision`,
   `embedding`, `insert`, `overview`, `watchOuts`, `diff`, `swap`). Use pino fields only, never
   document text (RULES: never log content).
2. **LLM usage.** In each `llm.ts` call, log `{ op, model, latencyMs,
   usageMetadata.promptTokenCount, candidatesTokenCount, thoughtsTokenCount }`. The
   `thoughtsTokenCount` field proves F-01.
3. **Chat time to first token.** Log in `answerQuestionStream`: rewrite ms, embed ms, SQL ms,
   first-token ms, total ms.
4. **Request timing.** Already available from `pino-http` `responseTime`. Record
   `GET /workspace/tree` p50 and p95 and the response size with 20 docs and 30 conversations.
5. **Baseline run.** Take the eval docs plus one 10-page scanned PDF. Record the numbers in this
   file under §8.

### Phase 1: Quick wins (no schema change, no new dependencies), about 1–2 days

**1.1 Turn thinking off where it adds nothing (F-01)**
- Add `thinkingConfig: { thinkingBudget: 0 }` to these calls:
  - `rewriteQuery`
  - `generateOverview`
  - `summarizeVersionChanges`
  - `transcribePage`
- `extractWatchOuts` and `streamAnswer` get a budget from env (`LLM_THINKING_WATCHOUTS`,
  `LLM_THINKING_ANSWER`, default `-1` = dynamic). We tune them only with eval evidence.
- Verify: `thoughtsTokenCount` reaches 0 on those ops, follow-up time to first token drops, and
  eval citation and answer scores are unchanged.

**1.2 Single Gemini client.** Create one module-level `GoogleGenAI` lazily and share it between
`llm.ts` and `embeddings.ts`. Keep the "not configured → 503" behavior.

**1.3 Wake the worker on upload (F-02)**
- Export `wakeIngestionWorker()` from `worker.ts`. It runs `void tickWorker()` only when the
  worker has been started, so it does nothing in tests.
- Call it after the `QUEUED` row commits in `createDocument` and `createDocumentVersion`.
- Raise `POLL_INTERVAL_MS` to 15s. It stays as a fallback for crash recovery and for jobs
  queued while all slots are busy, and `finally` already re-ticks when a slot frees up.
- Also call `tickWorker()` in the task's `finally` so a finished job pulls the next one at once.

**1.4 Parallel summarizing stage (F-03)**
- In `pipeline.ts`, run `generateDocumentOverview`, `generateDocumentWatchOuts`, and
  `prepareVersionDiff` → `buildAndSaveVersionChangeSummary` with `Promise.all`.
- The three are independent: each reads `parsed.pages` and `chunks`, and watch-outs reads the
  previous version's stored watch-outs.
- Keep each one's existing degrade behavior: overview returns `null`, the change summary keeps
  `.catch`, and the watch-outs error handling stays as it is.
- The change summary must still be saved **before** the swap transaction (ai-log entry
  2026-12-14).

**1.5 Bounded parallel vision (F-04)**
- In `parsePdf.ts`, transcribe `targets` with a concurrency of 3: a small in-file worker pool of
  about 10 lines, no `p-limit` dependency.
- Keep page order by writing into `pages[pageNum - 1]`.

**1.6 Global LLM concurrency cap (F-14)**
- Put a tiny semaphore in `llm.ts` (default `LLM_MAX_CONCURRENT=6`).
- Every ingestion-side `generateContent` and `embedContent` call acquires it. Chat streaming
  bypasses it so users never queue behind ingestion.
- Ceiling: the cap is per process, so Phase 5 multi-instance needs a shared limiter.
- Must land together with 1.4 and 1.5.

**1.7 Parallel retrieval SQL (F-05).** Run the vector and keyword queries in `retrieveChunks`
with `Promise.all`. They are independent.

**1.8 Cacheable PDF endpoint (F-06)**
- Replace the manual stream with `res.sendFile(resolveStoragePath(key), { headers: {…} })`.
  Express's `send` gives `Range`, `ETag`, `Last-Modified`, and 304 for free.
- Add `Cache-Control: private, max-age=31536000, immutable`. A version's file never changes
  under its id; a new version gets a new id and URL.
- Keep `Content-Disposition: inline`, the `nosniff` header, the ownership check, and the 404
  behavior.
- Verify: the second open of the source panel gets 304 or a disk-cache hit (DevTools), and
  react-pdf range loading works.

**1.9 Stop double polling on the document page (F-07)**
- Change `useEffect(() => loadDetail(), [loadDetail, tree])` in `documents/[id]/page.tsx`. It
  should refetch only when this document's entry in the tree changes (compare its
  `pendingVersion` or `updatedAt`), not on every tree object.
- Drop the page's own 3s interval, because the tree poll (and later SSE) already covers it.

### Phase 2: Push instead of poll (F-10), about 2 days

The worker runs in the API process, so an in-process `EventEmitter` is enough. **No Redis
pub/sub is needed.**

1. **Event bus.** Add `api/src/lib/events.ts` with one `EventEmitter`. The worker emits
   `version.updated { userId, documentId, versionId, status, stage }` on every stage change,
   on READY, and on FAILED (the same places that call `updateMany({ stage })`).
2. **SSE endpoint.** Add `GET /api/workspace/events`:
   - `requireAuth`, the same SSE headers as chat (RULES: no compression, `flushHeaders`);
   - subscribe filtered by `req.userId`;
   - send a heartbeat comment every 25s;
   - unsubscribe on `close`.
   It sends only ids and status, never document text.
3. **Web.**
   - `WorkspaceProvider` opens one `EventSource('/api/workspace/events')`.
   - On `version.updated`: patch the matching doc's status and stage in local state. On
     READY or FAILED, also run one `refreshTree()` and fire a window event that the document
     page listens to for a `loadDetail()`.
   - Replace both 3s intervals with a **30s safety poll** that runs only while something is
     pending and only if the EventSource is not open.
4. **Worker.** Phase 1.3 already made the worker event-driven. Nothing more is needed until
   there are multiple processes.
5. **Verify.**
   - Upload: the status badge goes through each stage with no 3s steps.
   - The network tab shows no repeated tree requests.
   - Kill the API mid-processing: the UI falls back to the 30s poll, and EventSource reconnects
     on its own.
6. **Later, multi-instance.** Swap the emitter for Postgres `LISTEN/NOTIFY`, called through
   `pg_notify` in the same transaction as the status update. Still no Redis.

### Phase 3: Slim the read paths (F-08, F-09), about 2–3 days

**3.1 Precompute "outdated answers" at version swap (F-09)**
- **Schema:** `MessageCitation.passageChanged Boolean?` (null = not checked yet).
- **Write path:** inside the swap step in `pipeline.ts`, after the new chunks exist:
  - load the citations where `documentId = doc` and `versionId <> newVersionId`;
  - run the existing `isPassageUnchangedInLiveText(supportingText, quote, newVersionText)`
    against the in-memory new chunks;
  - `updateMany` `passageChanged` true or false in batches.
  - This runs once per new version, not once per page view.
- **Read path:** `buildOutdatedInfoByMessageId` uses `passageChanged` instead of loading live
  text. Delete `getLiveTextsByVersionIds` from the read path. `getOutdatedConversationIds`
  becomes one SQL query:

  ```sql
  SELECT DISTINCT m."conversationId"
  FROM "Message" m
  JOIN "MessageCitation" c ON c."messageId" = m.id
  JOIN "Document" d ON d.id = c."documentId"
  WHERE m."userId" = $1
    AND m."conversationId" = ANY($2)
    AND m.role = 'ASSISTANT'
    AND m.status = 'COMPLETE'
    AND c."sourceDeleted" = false
    AND c."versionId" <> d."currentVersionId"
    AND c."passageChanged" = true
    AND NOT EXISTS (
      SELECT 1 FROM "Message" r
      WHERE r."reaskedFromMessageId" = m.id
        AND r.status IN ('COMPLETE', 'NOT_FOUND')
    )
  ```

- **Backfill:** a one-off script computes `passageChanged` for existing outdated citations, the
  same logic run once.
- **Deleting a version** that was current: the swap goes back to an older version, so rerun the
  same recompute in `deleteDocumentVersion`.
- **Verify:** the existing F1 tests (`f1WhatChanged.test.ts`) pass unchanged. Add one test:
  upload v2 with a changed cited passage → the flag is true, and the tree shows outdated
  without loading chunk text.

**3.2 Slim tree DTO (F-08)**
- **Schema:** `DocumentVersion.watchOutCount Int?` and `newWatchOutCount Int?`, written when
  watch-outs are saved (ingestion and on-demand).
- Split `documentSelect`:
  - `documentListSelect`, used by the tree and the list, has no `overview` and no `watchOuts`
    JSON. It keeps `suggestedQuestions` only if the sidebar or palette really shows them;
    check with grep, otherwise drop them.
  - `documentDetailSelect` keeps everything for `GET /documents/:id`.
- **Verify:** the tree response size drops (compare with the Phase 0 number) and the UI shows
  the same counts.

### Phase 4: Ingestion cost and resilience (F-11, F-12, F-13), about 3 days

**4.1 Reuse embeddings for unchanged chunks (F-11)**
- **Schema:** `Chunk.embedHash String`, computed as sha256 of
  `EMBEDDING_MODEL + EMBEDDING_DIM + embedText`. Index it as `(documentId, embedHash)`.
- **In the pipeline:**
  - Before embedding, load `{embedHash, embedding::text}` from the current version's chunks.
    They still exist, because the old chunks are deleted only in the swap transaction.
  - Embed only the misses and copy the hits.
  - Log `{ reused, embedded }` counts.
- **Bonus:** re-uploading the identical file (same `sha256` for the same document) reuses 100%.
- **Verify:** v1 → v2 eval (15 → 20 days) embeds only the changed chunks, and retrieval eval is
  unchanged.

**4.2 Automatic retry with backoff (F-12)**
- **Schema:** `DocumentVersion.runAfter DateTime?`.
- **Pipeline catch:**
  - On a retryable error (`isRetryableProviderError`, `EMBEDDING_FAILED`, `AI_UNAVAILABLE`)
    and `attempts < 3`: set `status QUEUED`, `stage null`, and
    `runAfter = now + 30s × 2^attempts`. Do not set FAILED.
  - Non-retryable errors still go to FAILED: `NO_TEXT`, `TOO_MANY_PAGES`,
    `CONTEXT_LIMIT_EXCEEDED`, and parse errors.
- **Claim query:** add `AND ("runAfter" IS NULL OR "runAfter" <= NOW())`.
- **UI:** the status shows "Retrying shortly", using the existing stage text slot.
- This is the BullMQ "attempts + backoff" feature in one column.

**4.3 Background jobs for on-demand LLM work (F-13)**
- Add a small `Job` table:

  | Column | Type |
  |--------|------|
  | `id` | |
  | `type` | `WATCH_OUTS` or `CHANGE_SUMMARY` |
  | `userId` | |
  | `targetId` | |
  | `status` | |
  | `attempts` | |
  | `runAfter` | |
  | `error` | |
  | `createdAt` | |

  The claim uses the same `FOR UPDATE SKIP LOCKED` as the worker, and the same worker loop
  claims from both tables.
- `POST /:id/watch-outs` and `…/changes/retry` return **202** with the job state. The UI shows
  "Finding watch-outs…" and gets the result through the Phase 2 SSE event.
- Keep the ingestion queue on `DocumentVersion` as it is. Do not migrate working code.

**4.4 Query embedding cache.** Use an in-process LRU (a `Map` with a 500-entry cap) keyed by
sha256 of the normalized query text. Suggested questions are clicked often and repeat exactly.
- Ceiling: the cache is per process; it moves to Redis only in Phase 5.
- Do not cache answers: they depend on history and scope, and their citations point at chunk
  ids that change with every version.

### Phase 5: Scale-out, only when a trigger fires

Do these in order, and stop at the first step that solves the problem.

| Step | Trigger | Change |
|------|---------|--------|
| 5.1 Separate worker container | Ingestion CPU (pdf.js parse) slows chat, or deploys kill running jobs | Same image, `command: node dist/worker.js` (new entry that starts only the worker and cleanup); the API stops starting the worker. The Postgres queue already supports many workers safely (SKIP LOCKED). |
| 5.2 Postgres LISTEN/NOTIFY | More than one API instance, or 5.1 done (worker events must cross processes) | Replace the in-process emitter (Phase 2) and the wake call (1.3) with `pg_notify`. No new infrastructure. |
| 5.3 Redis | More than one API instance behind a load balancer | Only for: (a) the `express-rate-limit` store (`rate-limit-redis`), because in-memory limits multiply per instance; (b) the shared LLM semaphore (1.6) and the query embedding cache (4.4). |
| 5.4 BullMQ | Redis already exists for 5.3 **and** we need scheduled or repeatable jobs, priorities, per-queue rate limits against Gemini across many workers, or a jobs dashboard | Move the `Job` table types first. Move ingestion last, if ever. |

Why the Postgres queue beats BullMQ until then:
- Job creation commits in the **same transaction** as the upload row.
- BullMQ means a dual write (Postgres row plus Redis job). Either side can fail alone, and then
  needs reconciliation.
- Status already lives in Postgres for the UI.

### Phase 6: Ops hygiene, about half a day, any time

- **Web image:** `output: "standalone"` in `next.config.ts`; runtime copies `.next/standalone`
  and `.next/static` only, and runs `node server.js`. Check that rewrites still read
  `API_INTERNAL_URL` at runtime (F-15).
- **API image:** run `prisma migrate deploy` as a one-shot compose service or init step, not on
  every container start. That matters once there are several replicas (5.1).
- **Compose:** healthcheck for `api` on `/api/health`; `web` `depends_on: api: condition:
  service_healthy`.
- **Prisma:** set `connection_limit` in `DATABASE_URL` explicitly, sized as
  `(API + worker processes) × limit < Postgres max_connections`.

## 5. Explicitly not doing, and why

| Idea | Why not |
|------|---------|
| HNSW or IVFFlat vector index | Per-user exact search covers at most 2,000 rows. An ANN index with a `userId` filter post-filters and can return fewer than K results. REQUIREMENTS §2 rules it out. Revisit only with shared or org-wide corpora. |
| Redis cache for sessions | The session lookup is a unique-index hit, under 1 ms. A cache adds invalidation on logout and account delete for no gain. |
| Caching LLM answers | Answers depend on history, scope and version; their citations reference chunk ids. Stale-answer risk is high and the hit rate is low. |
| Compression middleware | RULES forbid it because it breaks SSE through the rewrite. Phase 3 shrinks payloads at the source instead. |
| React Query or SWR | REQUIREMENTS §2 rules it out. SSE plus local patching covers what we need. |
| Microservices or a separate retrieval service | REQUIREMENTS §2. A worker container (5.1) is the only split worth making. |

## 6. Rule conflicts and approvals needed

- Phases 0–4 and 6 add **no new npm dependencies** and **no new infrastructure**.
- Schema changes need Prisma migrations:
  - Phase 3: `passageChanged`, `watchOutCount`, `newWatchOutCount`;
  - Phase 4: `embedHash`, `runAfter`, the `Job` table.
- Phase 5.3 and 5.4 need product-owner approval **and** an edit to REQUIREMENTS §2 ("Deliberately
  NOT used"). RULES require approval before any new dependency.

## 7. Rollout order and expected gain

| Order | Items | Expected gain (estimates, confirm against Phase 0 numbers) |
|-------|-------|-------------------------------------------------------------|
| 1 | Phase 0 | Baseline numbers |
| 2 | 1.1, 1.2, 1.7 | Follow-up time to first token about 1–3s faster; lower token cost |
| 3 | 1.3–1.6 | Upload → READY much faster on multi-page or scanned docs (summarizing about max instead of sum; vision about 3× faster) |
| 4 | 1.8, 1.9 | Instant PDF re-open; about ⅓ of the polling requests gone |
| 5 | Phase 3 | Tree request goes from "loads document text" to plain indexed queries; payload several times smaller |
| 6 | Phase 2 | Polling removed; live status |
| 7 | Phase 4 | New-version embedding cost scales with the diff; transient failures self-heal; no long HTTP requests |
| 8 | Phase 6 | Smaller images, safer deploys |
| — | Phase 5 | Only on trigger |

Ship each order step as its own PR with its before and after numbers in the description.

## 8. Baseline and results (fill in)

| Metric | Before | After | PR |
|--------|--------|-------|----|
| Upload → READY, 10-page text PDF | 16,162 ms wall (14,913 ms pipeline: 70 parse, 1,546 embed, 5,234 overview, 7,967 watchOuts) | 11,886 ms wall (-26.5%; wake lag 226 ms; 3,526 overview hidden behind parallel 9,855 watchOuts) | Phase 1 |
| Upload → READY, 10-page scanned PDF | 31,936 ms wall (29,729 ms pipeline: 20,940 vision 10pp, 1,514 embed, 4,126 overview, 2,992 watchOuts) | 24,729 ms wall (-22.6%; vision stage 12,370 ms = 1.69x faster; wake lag 1 ms) | Phase 1 |
| v2 upload: chunks embedded or reused | 10/10 embedded, 0 reused (11,313 ms wall; 10,038 ms pipeline; 8,264 ms summarizing+diff sequential) | 10/10 embedded, 0 reused (12,376 ms wall before thinking=0 tuning; 1,273 overview + 3,441 diff hidden behind parallel 10,543 watchOuts; chunk reuse in Phase 4) | Phase 1 |
| Follow-up question time to first token p50 | 4,743 ms (3 follow-ups: 3,132 / 4,743 / 4,843 ms; initial 1,239 ms; rewrite 792–3,511 ms, embed ~420 ms, sql 8–15 ms) | 4,672 ms before thinking=0 tuning (sqlMs dropped to 4–11 ms); Q1–Q9 after thinking=0 averaged ~552–1,401 ms before 500 RPD quota cutoff | Phase 1 |
| `GET /workspace/tree` p95 and size (20 docs, 30 chats) | p50 19 ms / p95 23 ms; 38,532 bytes (37.6 KB) | p50 14 ms / p95 20 ms; 36,025 bytes (35.2 KB; payload slimming in Phase 3) | Phase 1 |
| Requests per minute from one idle tab while processing | ~60 req/min on `/documents/[id]` (double 3s poll + tree-effect refetch); 20 req/min on workspace list | ~20 req/min on `/documents/[id]` (-66.7%; document 3s poll removed, signature-gated refetch) | Phase 1 |
| Thought tokens per ingestion | 0 observed (`thoughtsTokenCount: null` across 51 bench calls + 53 eval calls on `gemini-2.5-flash`) | 0 with `thinkingBudget: 0` tuned defaults (caught & avoided 27,939 watch-out / 1,302 answer thought tokens when explicit `-1` was enabled) | Phase 1 |
