# TECH-10: Chat service, resumable answers, and search improvements (scaling phase 4)

**Status:** APPROVED by the owner on 2026-12-29 (all 3 PRs done: resumable SSE answers, separate chat service, search changes)
**Note on numbering:** Scaling phase 3 (AI gateway: paid provider, shared quota, cost per user, `src/ai/` split) is deferred on owner instruction. Same Docker image is reused, so Phase 4 does not need to wait on `src/ai/`.
**Goal:** chat runs in its own container so deploys and heavy document/API traffic do not cut live answers, a dropped connection or page reload resumes an in-flight answer without losing it, and retrieval handles single-document slots plus optional flag-gated reranking.

## 1. Problem

| Today | Effect |
| --- | --- |
| Chat routes live inside `api` | Restarting or scaling `api` couples lightweight CRUD (auth, documents, folders, dates) with long-lived SSE streams |
| Closing the socket aborts generation (`chat.routes.ts` `res.on("close")`) | A tab reload, Wi-Fi blip, or proxy drop destroys the in-flight answer and wastes provider calls |
| `MAX_CHUNKS_PER_DOC = 5` caps retrieval even when fewer docs match (TECH-01 F13) | Single-document searches return at most 5 chunks instead of `RETRIEVAL_TOP_K` (8) |
| RRF merges vector and keyword ranks with no section/phrase boost or reranking | Relevant passages that share exact headings or phrasing can rank below weaker chunks |

## 2. Design in short

```
Browser ─► web (Next.js standalone + forwarded-for.cjs)
             ├─ /api/conversations, /api/conversations/* ─► chat container (xN, :4001)
             └─ /api/*                                   ─► api container  (xN, :4000)
                                                              │
               chat ──► Postgres (Message, AnswerStream, Chunk retrieval)
               chat ──► Valkey   (rate limit, Find all lock, provider health, ID-only wake/cancel ping)
               chat ──► AI providers (existing lib/llm.ts + lib/embeddings.ts)
```

- **Same repo, same image, new entrypoint:** `node dist/chatServer.js`, mirroring `worker` (TECH-09). Zero monorepo tooling, zero shared package, zero duplicated `lib/llm.ts` / `lib/embeddings.js` code.
- **Postgres is the truth for resumable answers** (consistent with TECH-08 §5 and TECH-09): streamed text and terminal payloads live in `AnswerStream`, never in Valkey. Valkey pub/sub sends ID-only wake/cancel pings (`"tick"`, `"cancel"`) with a 500 ms DB poll fallback when Valkey is down.
- **Disconnect != stop:** closing the HTTP socket leaves generation running to completion. Only the Stop button requests cancellation.
- **No new npm dependencies** in the recommended design.

## 3. Resumable SSE answers (PR 1)

### 3.1 Database change (`AnswerStream`)

Add `AnswerStream` table (one migration, `MessageStatus` enum unchanged):

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `UUID` PK | Also sent as `streamId` |
| `userId` | `UUID` FK → `User` (`Cascade`) | Scoped on every query |
| `conversationId` | `UUID` FK → `Conversation` (`Cascade`) | Scoped on every query |
| `userMessageId` | `UUID` | The user question that started the stream |
| `assistantMessageId` | `UUID?` | Set when finalized (`COMPLETE` / `NOT_FOUND` / `ERROR`) |
| `status` | `String` | `RUNNING` · `COMPLETED` · `STOPPED` · `FAILED` |
| `cancelRequested` | `Boolean` default `false` | Set by Stop endpoint |
| `stages` | `Json` default `[]` | Additive §7.4 `status` events only (never passage text) |
| `content` | `String` default `""` | Buffered assistant tokens, flushed every `STREAM_FLUSH_MS` (250 ms) |
| `seq` | `Int` default `0` | Increments on every flush / stage / terminal transition |
| `finalPayload` | `Json?` | Exact `final` event JSON once finished |
| `errorCode` | `String?` | Error code when `FAILED` |
| `errorMessage` | `String?` | User-safe error text when `FAILED` |
| `heartbeatAt` | `DateTime` | Updated every 5 s while `RUNNING` |
| `createdAt` | `DateTime` default `now()` | |
| `expiresAt` | `DateTime` | `now + STREAM_TTL_MINUTES` (15 min) once terminal |

Indexes: `(userId, conversationId, status)`, `(status, expiresAt)`.

### 3.2 Lifecycle and endpoints

1. **`POST /api/conversations/:id/messages`** (existing route, backwards compatible):
   - Auth, origin check, `askRateLimit`, ownership check (`404` if not yours), and `FIND_ALL_BUSY` lock check stay before creating any row (unchanged).
   - Creates the user `Message`, updates `Conversation.title` / `updatedAt`, and creates `AnswerStream` (`status: "RUNNING"`) in one `prisma.$transaction`.
   - Starts `answerQuestion` detached from `res` (with its own `AbortController` tied to cancellation/shutdown, **not** `res.on("close")`).
   - Emits `X-Stream-Id: <streamId>` header and additive first SSE event:
     ```
     event: stream  data: {"streamId":"...","seq":0}
     ```
   - Existing `status`, `token`, `final`, `error`, and `: keep-alive` events stay unchanged. Old clients ignore `event: stream`.
   - On `res.on("close")`, detach the writer only — generation keeps running and flushes to Postgres.
   - Buffers tokens and flushes `content` + `seq` + `heartbeatAt` every `STREAM_FLUSH_MS` (250 ms), publishing an empty ping on Valkey channel `doclens:stream:<streamId>`.
   - On completion (`COMPLETE` / `NOT_FOUND` / `ERROR`), one transaction saves the assistant `Message` + citations and marks `AnswerStream` `COMPLETED` with `finalPayload` and `expiresAt`.
   - On cancellation (`cancelRequested = true`), aborts the LLM call, skips saving an assistant reply (same as today), and marks `AnswerStream` `STOPPED` with `expiresAt`.
   - If a cited document is deleted mid-stream and `MessageCitation` FK fails on save, catch cleanly, mark `FAILED` (`SOURCE_DELETED`: "A source document was deleted while answering. Please ask again."), and leave no orphan rows.

2. **`GET /api/conversations/:id/streams/:streamId?from=<charOffset>&stageFrom=<stageIndex>`** (also accepts `Last-Event-ID` header for `seq`):
   - `requireAuth`, checks `(id, conversationId, userId)` → `404 NOT_FOUND` otherwise.
   - Replays missing `stages` (`stageFrom..end`) and `content.slice(from)` (or full `content` if `from` omitted).
   - If `RUNNING`, subscribes to Valkey wake channel (dedicated subscriber client; falls back to 500 ms DB poll when Valkey is down) and streams new `status` / `token` deltas plus `: keep-alive` every `SSE_HEARTBEAT_MS`.
   - **Stale owner check:** if `RUNNING` and `now - heartbeatAt > 30 s` (owner crashed with `SIGKILL`), atomically mark `FAILED` (`INTERRUPTED`: "The answer was interrupted. Please try again.") using `updateMany` guarded on `status: "RUNNING"` and `heartbeatAt < cutoff`, then emit `error` and end.
   - When terminal: emits `final` (`COMPLETED`), `stopped` (`STOPPED`, additive event), or `error` (`FAILED`) and closes cleanly.

3. **`GET /api/conversations/:id/streams/active`**:
   - `requireAuth` + ownership check (`404`).
   - Returns `{ stream: null }` or `{ stream: { streamId, userMessageId, status, seq, stageCount, startedAt } }`.
   - No document text returned here; client attaches via the stream endpoint above.

4. **`POST /api/conversations/:id/streams/:streamId/stop`**:
   - `requireAuth` + ownership check (`404`).
   - Sets `cancelRequested = true` (if still `RUNNING`), publishes `"cancel"` on Valkey channel `doclens:stream:cancel:<streamId>` so whichever `chat` replica owns the stream aborts within milliseconds. Replica also polls `cancelRequested` on each 250 ms flush as fallback when Valkey is down.
   - Returns `202 { ok: true }` (idempotent if already terminal).

5. **Cleanup:** worker's hourly cleanup deletes `AnswerStream` rows where `expiresAt < now` (or `RUNNING` with `heartbeatAt < now - 15 min`). `User` and `Conversation` deletes cascade immediately (honors U6).

### 3.3 Web client behavior (`web/src/lib/stream.ts`, `web/src/app/(app)/chat/[id]/page.tsx`)

- Track `activeStreamId`, `receivedChars`, and `receivedStages` in refs/state.
- On network/body drop **without** Stop clicked and **without** terminal event: wait 500 ms, 1 s, 2 s (max 3 attempts) calling `GET /api/conversations/:id/streams/:streamId?from=<receivedChars>&stageFrom=<receivedStages>`. Do **not** append duplicate tokens (server sends delta from `from`).
- On `onFinal`, replace streamed text with `final.content` as today.
- On Stop button click: call `POST .../streams/:streamId/stop` AND abort local `fetch`.
- On `/chat/[id]` load / refresh: call `GET .../streams/active` alongside `GET .../messages`; if a stream is `RUNNING`, attach from `from=0&stageFrom=0` and keep showing progress until terminal.
- Error/empty states preserved; Stop button disabled while stop request runs.

## 4. Separate `chat` service (PR 2)

### 4.1 Server split

- New `api/src/chatApp.ts`: `createChatApp()` mounts shared security/logging middleware (`trust proxy = 1`, `helmet`, `cookieParser`, `express.json`, `httpLogger`, `originCheck`), `GET /api/health` (DB `SELECT 1`), `/api/conversations` (`chatRouter`), 404 + `errorHandler`.
- Extract shared base middleware helper (`api/src/baseApp.ts`) so `app.ts` and `chatApp.ts` do not duplicate setup.
- New `api/src/chatServer.ts`: connects Valkey (plus dedicated subscriber client for stream wake/cancel), starts `startProviderHealthSync()`, listens on `CHAT_PORT` (4001).
  - **Graceful shutdown (`SIGTERM` / `SIGINT`):** stops accepting new connections, keeps Postgres + Valkey open while open requests and running streams finish (up to `55 s` counted from the signal, inside Compose `stop_grace_period: 65s`), marks any remaining running streams `FAILED` (`INTERRUPTED`), then closes Valkey/queues/DB.
- `api/src/app.ts`: mount `/api/conversations` only when `env.CHAT_ROUTES_ENABLED` is `true` (default `true` so existing Supertest tests and single-process dev keep working unchanged). Compose sets `CHAT_ROUTES_ENABLED=false` on `api`.

### 4.2 Compose and Next.js proxy

- `docker-compose.yml`:
  - Add `chat` service using same `./api` build/image (shared `image: doclens-api:latest` recommended so `migrate`, `api`, and `chat` build once), `command: ["node", "dist/chatServer.js"]`, `init: true`, `stop_grace_period: 65s`, healthcheck on `http://127.0.0.1:4001/api/health`, `restart: unless-stopped`, internal only (a fixed host port would stop a second replica from starting).
  - `api`: sets `CHAT_ROUTES_ENABLED: "false"`.
  - `web`: add build arg `CHAT_INTERNAL_URL: http://chat:4001`, `depends_on` both `api` (`service_healthy`) and `chat` (`service_healthy`).
  - Pass `CHAT_PORT`, `STREAM_FLUSH_MS`, `STREAM_TTL_MINUTES`, `RERANK_ENABLED`, `RERANK_CANDIDATES`, `RERANK_TIMEOUT_MS` in the `api-env` YAML anchor so containers receive them.
- `web/next.config.ts` (rewrites checked top-to-bottom):
  1. `/api/conversations` → `${chatInternalUrl}/api/conversations`
  2. `/api/conversations/:path*` → `${chatInternalUrl}/api/conversations/:path*`
  3. `/api/:path*` → `${apiInternalUrl}/api/:path*`
  - `chatInternalUrl = process.env.CHAT_INTERNAL_URL ?? apiInternalUrl` (keeps local single-process dev working).
- `web/Dockerfile`: add `ARG CHAT_INTERNAL_URL` + `ENV CHAT_INTERNAL_URL=${CHAT_INTERNAL_URL}` in build stage.
- **Note on proxy IP:** `web/forwarded-for.cjs` already appends the peer IP to every proxied request, so `chat` with `trust proxy = 1` enforces the exact same shared Valkey `askRateLimit`.
- **Database pool:** `chat` uses its own Prisma pool (`connection_limit=10` in Compose). With 1 `api` + 1 `worker` + 1 `chat` = 30 max connections (well under Postgres default 100); document cap if scaling `chat` past 3 replicas.

## 5. Better search and optional reranking (PR 3)

All chunk queries remain inside `api/src/chat/retrieval.ts` (RULES §0 rule 2). All prompts live in `api/src/chat/prompts.ts` (RULES §0 rule 7). All LLM calls go through `api/src/lib/llm.ts` + `withTextFallback`.

1. **Single-document slot fill (TECH-01 F13, always on):**
   - Keep the `perDocument = 5` first pass so multi-document searches stay balanced.
   - If `selected.length < limits.topK` after that pass, fill remaining slots with skipped chunks in RRF order. A 1-document chat now receives up to `topK` (8) passages instead of 5.
2. **Exact phrase bonus (pure TypeScript, zero extra calls, always on).** The planned heading boost was built, measured and removed: `embedText` already contains the section path, so it counted headings twice. On 38 questions over 56 similar sections it helped none and moved 1 or 2 right answers from first to second place, at every strength tried. What was built:
   - Keep `to_tsvector('simple', ...)` unchanged so non-English documents (§10) are not harmed.
   - `mergeRanked` in `retrievalRank.ts` adds `+0.0025` when a literal multi-word phrase (≥ 3 chars, quoted or a full short query) appears verbatim in `content`. Pure function with unit tests.
3. **Optional listwise reranker (`RERANK_ENABLED=false` default):**
   - **Why flag-gated:** we are currently on free-tier provider quotas, so every extra LLM call risks 429s and adds latency. Turn on only after measuring gain with `eval/run-eval.ts` (or after moving to a paid key). Measured 2026-12-30 on the free tier: no gain (the right section was already first for 24 of 24 questions) and a median of 3.3 s per call, above the 2.5 s limit, so it stays off.
   - **How:** when `RERANK_ENABLED=true` and `sorted.length > limits.topK`, send up to `RERANK_CANDIDATES` (20) short excerpts (`<= 400` chars each, escaped inside `<sources>`) to `rerankChunks()` (`LLM_MODEL_FAST` via `withTextFallback`, `thinkingBudget: 0`, JSON zod-validated array of passage indices, timeout `RERANK_TIMEOUT_MS = 2500`).
   - **Strict safety rules:**
     - Reranker can **only reorder** already-retrieved candidates; it can never inject chunks or weaken `MIN_RELEVANCE` / `validateCitations`.
     - `bestSimilarity` and `keywordCount` still come from the raw vector/keyword legs so the not-found gate is untouched.
     - Fail-open: timeout, invalid JSON, duplicate/out-of-range indices, or provider error falls back silently to RRF order (count/duration logged only, never text).
     - Prompt-injection rule: excerpts live inside `<sources>` with `</source>` escaped.
   - **Alternatives considered & rejected:**
     - Dedicated external rerank API (e.g. Cohere, NVIDIA `/v1/ranking`): new key/vendor dependency; NVIDIA trial endpoints already hit `400 DEGRADED` earlier.
     - Local cross-encoder (`@huggingface/transformers` / ONNX): heavy dependency, large model download, extra RAM alongside ClamAV (~1 GB).

## 6. Settings (`.env.example`, `api/src/env.ts`, `docker-compose.yml`)

| Variable | Default | Notes |
| --- | --- | --- |
| `CHAT_PORT` | `4001` | Port `chatServer.ts` listens on |
| `CHAT_ROUTES_ENABLED` | `true` | Set `false` on `api` in Compose so only `chat` serves `/api/conversations` |
| `CHAT_INTERNAL_URL` | (falls back to `API_INTERNAL_URL`) | Web build-time rewrite target for `/api/conversations*` |
| `STREAM_FLUSH_MS` | `250` | Flush interval for `AnswerStream.content` |
| `STREAM_TTL_MINUTES` | `15` | Retention for terminal `AnswerStream` rows before hourly cleanup |
| `RERANK_ENABLED` | `false` | Enables optional fast-model listwise rerank |
| `RERANK_CANDIDATES` | `20` | Max RRF candidates sent to reranker |
| `RERANK_TIMEOUT_MS` | `2500` | Fail-open timeout for reranker call |

## 7. Security and privacy

- Every new route uses `requireAuth`, checks `userId` from session + `conversationId` + `streamId`, returns `404 NOT_FOUND` on mismatch.
- `AnswerStream` holds derived answer text only in Postgres (never Valkey, never logs), cascades on `User` and `Conversation` delete, and is swept hourly once 15 min old. Only a completed answer keeps its text for replay; stopped, failed, and interrupted ones are emptied at once. Deleting a document or version removes all finished copies of that user in the same transaction.
- Logs record only `streamId`, `conversationId`, `userId`, `status`, `seq`, counts, and timings — never questions, tokens, quotes, or excerpts.
- Valkey pub/sub channels carry IDs / empty wake pings / `"cancel"` only.
- Stop endpoint enforces `originCheck` (non-GET).

## 8. Not in this phase, and done when

**Not in this phase:** paid AI provider, shared AI quota, cost per user, `src/ai/` refactor (deferred Phase 3); CI/monitoring/backups (Phase 5); dedicated cross-encoder or vector ANN index; PgBouncer / read replica.

**Done when**

1. Mid-stream network drop or tab reload on `/chat/[id]` resumes from the exact offset with zero duplicated tokens and finishes `COMPLETE` with valid citations.
2. Refreshing `/chat/[id]` during a `RUNNING` stream reattaches automatically via `streams/active`.
3. Clicking Stop cancels generation on whichever `chat` replica owns it and saves no assistant message; closing the tab does **not** cancel.
4. User B gets `404` on User A's `streams/active`, `streams/:streamId`, and `streams/:streamId/stop`.
5. Valkey stopped: resume falls back to DB polling and Stop still cancels; Valkey holds zero answer text.
6. Killing a `chat` replica mid-stream marks the stream `FAILED` (`INTERRUPTED`) after heartbeat expiry instead of hanging forever.
7. Deleting a conversation or account removes all `AnswerStream` rows immediately; deleting a document or version removes the finished ones; expired terminal rows are swept hourly.
8. Docker Compose runs `api` (without chat routes) + `chat` (with healthcheck) + `web` rewriting `/api/conversations*` to `chat`; restarting `api` does not interrupt an open chat stream; `--scale chat=2` works with shared rate limits and Find all lock.
9. Single-document retrieval returns up to `RETRIEVAL_TOP_K` (8) chunks; phrase bonus tests pass; `RERANK_ENABLED=true` reorders safely and fails open on timeout/bad JSON/injection without changing the not-found gate; `RERANK_ENABLED=false` makes zero extra LLM calls.
10. `api` `npm run typecheck && npm test` and `web` `npm run typecheck` pass, plus live Docker + Chrome verification of reload-mid-stream, Stop, and `api` restart during streaming.

## 9. Approvals needed before coding

| # | What | Change |
| --- | --- | --- |
| 1 | `REQUIREMENTS.md` §2 | Narrow "Deliberately NOT used" for `microservices` (allow same-repo, same-image `chat` container, like `worker`) and `a reranker` (allow optional flag-gated listwise reranker via existing fast model, off by default); add `chat` to `Run:` |
| 2 | `REQUIREMENTS.md` §4, §5, §7.4, §11 | Document `AnswerStream` table, 3 stream endpoints, additive `stream` / `stopped` SSE events, detached generation vs explicit Stop, and new env vars (the `RERANK_*` ones together with the code in PR 3) |
| 3 | `RULES.md` §6 | Add `rerankChunks` to the `llm.ts` exports list, together with the code in PR 3 (prompt lives in `prompts.ts` per rule 7) |
| 4 | Database migration | New `AnswerStream` table (section 3.1) |
| 5 | Shared Compose image | Optional small cleanup: share `image: doclens-api:latest` across `migrate`, `api`, `worker`, `chat` so `./api` builds once |

## 10. PR split and order

| PR | Content | Works alone? |
| --- | --- | --- |
| 1 | `AnswerStream` migration, detached generation, Valkey wake/cancel + DB fallback, 3 stream routes, hourly cleanup, `web` reconnect + reload attach + Stop, tests | Yes (inside existing `api`) |
| 2 | `baseApp.ts`, `chatApp.ts`, `chatServer.ts`, `CHAT_ROUTES_ENABLED`, Compose `chat` service, `web` `CHAT_INTERNAL_URL` rewrite, scaling/restart tests | Yes |
| 3 | F13 single-doc slot fill, section/phrase boost, flag-gated `rerankChunks` + `PROMPTS.rerank`, unit/integration tests | Yes |

Each PR branches from `feat/master`, passes `typecheck` + `test` + live check, and merges into `feat/master` (never `main` unless asked).
