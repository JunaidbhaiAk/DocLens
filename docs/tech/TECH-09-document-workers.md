# TECH-09: Document workers (scaling phase 2)

**Status:** APPROVED by the owner on 2026-12-23. All three pull requests done (queue, lease and worker container; separate steps; virus scan and locked-down parsing)
**Goal:** documents are processed outside the API, a crash loses no work, and several copies of the API and the worker
can run together. Users can ask questions sooner, and a failed summary repairs itself.

## 1. Problem

| Today | Effect |
|---|---|
| The worker runs inside the API process | A heavy PDF slows login and chat |
| At startup the API resets every document "in progress" | A second copy would reset the first copy's work |
| A document is usable only after its summary and watch-outs are written | In one real upload, 86 s in total, most of it waiting for these two |
| A failed summary is stored as empty and never retried | "No summary available yet" for good |
| A retry starts from the first page | Scanned pages are sent to the AI again |
| A storage outage of about 3 minutes uses up all attempts | The user has to upload again |
| Uploaded files are parsed unscanned, in the process that holds all keys | One malicious file could reach everything |

## 2. Design in short

```
upload ─► API: one transaction writes the document and its Job row ─► BullMQ (Valkey) ─► worker container
                         ▲                                                                     │
                         └────────── Postgres: status, attempts, lease, results ◄──────────────┘
```

- **Postgres is the truth, BullMQ is the delivery.** The existing `Job` table is the outbox: a job is written in the
  same transaction as the thing it belongs to, so neither can exist without the other. No extra outbox table is needed.
- **BullMQ** delivers jobs at once, delays retries, limits how many run at a time across all workers, and notices when a
  worker stops responding. Its messages hold only the job id.
- **If Valkey loses everything**, a dispatcher in each worker finds waiting jobs in Postgres every 15 s and sends them
  again. Sending twice is harmless, because a worker must first claim the row.
- **Lease:** a claim sets a random token and an expiry, renewed while the job runs. Another worker may take the job over
  only after the expiry. Every result is written in a transaction that checks the token, so a worker that froze and
  came back cannot overwrite newer results.
- The startup reset and the polling worker are deleted.

## 3. Steps

| Job | What it does | Then |
|---|---|---|
| `PROCESS_VERSION` | 1 scan for viruses · 2 read the file · 3 split and embed · 4 make the version current | Status **READY**: the user can ask questions |
| `OVERVIEW` | Writes the summary, topics and suggested questions | Each of these runs on its own after READY, retries on its own, and never affects the others or the status |
| `WATCH_OUTS`, `KEY_DATES`, `CHANGE_SUMMARY`, `EMBED_BACKFILL` | As today | |

- The text read in step 2 is saved until the version's jobs are finished, so a retry never sends scanned pages to the AI
  again, not even when only one of them failed. It is deleted with the version, and at the latest after 7 days.
- "What changed" compares old and new passages before step 4 removes the old ones, as today; only its AI part moves.
- Two queues: `documents` for `PROCESS_VERSION` and `extras` for the rest, so summaries never hold up a new upload.

## 4. Retries

- Our own error rules decide, as today (`retryPolicy.ts`): three attempts with growing delays, longer when a provider
  says so, none for a daily limit or a broken file.
- **New:** our own outages (storage, scanner) do not use up attempts. The job tries again after 1, 2, then every 5
  minutes, for up to 24 hours.
- A job whose worker died counts as one attempt. After three such deaths it fails as `INTERRUPTED`, so one bad file
  cannot kill workers for ever.
- A failed summary shows "The summary could not be written" with a **Try again** button.

## 5. Worker container

- Same image as the API, started with `node dist/worker.js`. No published port. A health check reports a worker that can
  no longer reach Postgres.
- One worker runs 2 documents and 3 extras at a time. The number of AI jobs across all workers is capped in BullMQ,
  because the AI providers' limits do not grow with the number of workers. A real shared AI quota is phase 3.
- On shutdown it stops taking jobs and gets up to 60 s to finish. What remains is taken over after its lease ends.
- Hourly cleanup (orphan files, expired sessions, missing embeddings) moves from the API to the worker.
- The API no longer needs a worker to start, and login, chat and search work without one. Uploads wait.

## 6. Virus scan

- ClamAV in its own container, spoken to over its simple TCP protocol; no extra package. Measured on this computer:
  1.05 GB memory, 41 s to start, 1.4 s for a 10 MB file, the standard test virus is found.
- A file is scanned before anything reads it. Until then its preview answers 409 `FILE_NOT_SCANNED`.
- **Infected:** the stored file is deleted at once and the version fails with `FILE_INFECTED`: "This file was blocked
  because it contains a known virus." A new version that is infected leaves the current one in use.
- **Scanner down:** the document waits (section 4). It is never processed unscanned.
- The scanner updates its virus list from the internet. It never sends files anywhere.

## 7. Locked-down parsing

- PDF and Word parsing run in a separate process, started per document with Node's permission model: no network, no
  child processes, no file writes, no API keys in its environment. Checked on Node 26: all three are refused.
- Limits: 512 MB memory and 120 s. Over that, the document fails with a clear message and the worker keeps running.
- The worker keeps the AI calls: the process returns text and page images, and never talks to a provider.
- The worker container runs as a non-root user with a read-only file system.
- This is a strong extra layer, not a perfect wall: Node states that its permission model is not meant to stop
  malicious code on its own. That is why the file is scanned first and the process holds no secrets.

## 8. Database changes

| Table | Change |
|---|---|
| `Job` | New types `PROCESS_VERSION` and `OVERVIEW`; new columns `leaseToken`, `leaseUntil`, `waitingSince` |
| `DocumentVersion` | New column `scannedAt`. The state of the summary is read from its `OVERVIEW` job, as for watch-outs, so it needs no column. `attempts` moves to `Job`; `runAfter` stays only so the UI can show when the next attempt starts |
| `ParsedText` (new) | `versionId`, `userId`, text per page as JSON, whether it is complete or holds only the scanned pages read so far, `createdAt`. Removed with its version or account |

The database is empty since 2026-12-23, so nothing has to be converted.

## 9. Not in this phase, and done when

**Not in this phase:** paid AI, shared AI quota, cost per user (phase 3); separate chat service (phase 4); a dashboard
for the queue (phase 5).

**Done when**

1. The worker is killed in each of the four steps and in an extra job: the work finishes by itself, with no duplicate
   passages, dates or summaries.
2. Valkey is wiped while jobs wait and run: every document still finishes.
3. Two APIs and two workers run together: 20 uploads finish, each processed once, and restarting one API disturbs none.
4. A worker frozen past its lease cannot overwrite the result of the one that took over.
5. Deleting a document or account during every step leaves no rows, files or saved text.
6. A document can be asked about before its summary exists; a failed summary retries, and the button works.
7. Storage or scanner down for 10 minutes: the document waits, then finishes.
8. The test virus is blocked and its file is gone. An unscanned file cannot be opened.
9. A file that hangs or eats memory fails cleanly, and the next document works.
10. Login and chat response times stay normal while large PDFs are processed (measured before and after).

## 10. Approved by the owner

| # | What | Recommended |
|---|---|---|
| 1 | New package `bullmq` (MIT), running on Valkey | Yes |
| 2 | Two new containers: worker and ClamAV | Yes. Together about 1.2 GB more memory |
| 3 | Database changes in section 8 | Yes |
| 4 | Documents become usable before their summary is written | Yes |
| 5 | Scanner down means documents wait, never skip the scan | Yes |
| 6 | `REQUIREMENTS.md`: §2 (BullMQ, worker and ClamAV join the stack), §4 (tables), §5 (new answers), §6 (worker, steps, recovery), §10 (new edge cases), §11 (settings), §12 (crash tests) | Yes |
| 7 | `RULES.md`: §10 allows `bullmq`; §4 raw SQL rule covers lease claims | Yes |

## 11. Order and who builds what

| Pull request | Content | Who |
|---|---|---|
| 1 | Queue, lease, dispatcher, worker container, old worker removed | Gemini Helium: queue and dispatcher. Sonnet: worker container, cleanup move |
| 2 | Separate steps, saved text, early READY, summary status and button | Sonnet: steps. Gemini Helium: extras and web |
| 3 | Virus scan and locked-down parsing | Sonnet: parsing process. Gemini Helium: scanner |

Each one is merged into `feat/master` only when the app is complete and tested without the next. Claude (lead) writes the
database migration and the lease code's contract, reviews everything, and runs the crash tests.
