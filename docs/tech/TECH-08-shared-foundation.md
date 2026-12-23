# TECH-08: Shared foundation (scaling phase 1)

**Status:** APPROVED by the owner on 2026-12-23 (section 9, with RustFS as the storage), built and checked on 2026-12-23. Open: removing the old upload volume and then the `migrate-files` step
**Goal:** move everything that lives inside one API process or on one disk to shared services, so later phases can run
several copies. Users see no change, except fairer login limits.

## 1. Problem

| Today | Why it blocks a second copy |
|---|---|
| Uploaded files are on the API container's volume | A copy on another server cannot read them |
| Rate limits are counted in process memory | Each copy counts separately, so limits multiply |
| The "one Find all per user" lock is in memory | One user could run one scan per copy |
| "Provider is down" is remembered in memory | Each copy wastes a timeout learning the same thing |

Two existing faults were found while reading the code and belong here:

- **All visitors share one login limit.** The API does not trust the web proxy, so every request seems to come from the
  web container. Ten login or signup attempts in a minute, by anyone, block everyone for the rest of that minute.
- **The orphan sweep can delete a new upload.** It reads the list of known files first and the disk second. A file
  saved in between looks like an orphan.

## 2. What is added

| Part | Choice | Why |
|---|---|---|
| File storage | **RustFS** 1.1.0 container, spoken to only through the S3 API | Apache-2.0, one container, runs as non-root. No AWS account. It is young, and its docs advise backups for a single disk, so set up backups or managed storage (for example Cloudflare R2) before real users. Rejected: MinIO (community edition archived), SeaweedFS (more internal ports to lock down). Changing storage later is a settings change plus a file copy |
| Shared memory | **Valkey** container (Redis-compatible) | BSD licence; same protocol and clients as Redis |
| Packages (api) | `@aws-sdk/client-s3`, `ioredis`, `rate-limit-redis` | S3 client; Redis client that BullMQ also supports; shared store for the limiter we already use |

Image versions are pinned. Neither container publishes a port to the host, and the RustFS web console is off.

## 3. File storage

- `lib/storage.ts` stays the only file that knows where files live: `saveUploadedFile`, `readStoredFile`,
  `streamStoredFile` (with byte ranges), `removeFileIfExists`, `removeUserFiles`, `listStoredFiles`.
- Keys stay `{userId}/{versionId}`. No database change. The bucket is private; files are served only through the API
  after the ownership check, never by a public or signed link.
- Uploads still pass through the API (10 MB limit, type check, hash), then go to the bucket. The temp file is always removed.
- Parsers take a buffer instead of a path.
- The PDF viewer keeps working with range requests, the same headers, and 404 for a missing file.
- Storage is down: uploads and previews return 503 `STORAGE_UNAVAILABLE`. Chat, search and dates keep working. A queued
  document is retried under the existing retry rules, not failed at once.
- An outage longer than the three ingestion attempts (about 3 minutes) still marks a waiting document as failed.
- **Deletion promise:** deleting a document, version, folder or account removes its objects. A failed removal is logged
  and finished by the hourly sweep.
- The sweep lists the bucket first and the database second, and skips objects younger than one hour.

### Moving existing files

- A one-shot `migrate-files` step runs before the API starts, like `migrate` does for the database.
- For every version in the database it copies the file, reads it back and compares its SHA-256 with the stored one.
  It can be run again safely and skips files already moved.
- Any mismatch stops the start with a clear message. A file already missing from the old volume is reported and skipped.
- The old volume is mounted read-only and never changed by the step.
- **The old volume must then be removed.** It still holds copies of documents that users may delete later, which would
  break the deletion promise. This is a separate manual step, done only with the owner's OK after checking.

## 4. Rate limits

- The four limits keep their numbers and messages, but are counted in Valkey.
- Next.js does not add the visitor's address when it proxies `/api`, so the web container appends it
  (`web/forwarded-for.cjs`). A proxy placed in front of the web container later needs the trusted hop count raised.
- The API trusts exactly one proxy hop, so login limits count per visitor. Spoofed `X-Forwarded-For` values sent by a
  browser must not give a fresh limit; the build must prove this through the real web container, since Next.js passes
  that header along. If it cannot be made safe there, login is limited per email address as well.
- Compose stops publishing API port 4000 to the network (bound to `127.0.0.1`), or the proxy could be bypassed.
- Valkey is down: limits fall back to process memory, as today. Nobody is locked out, and limits are not switched off.

## 5. Find all lock and provider health

- **Lock:** one key per user with an owner token and a 2-minute expiry, renewed while the scan runs. Only the owner can
  release it. A crashed process frees the user within 2 minutes. If Valkey is down, the in-memory lock is used.
- **Provider health:** "down until" is written to Valkey and read by the other copies within 5 seconds. Each process
  keeps its own copy in memory, so no AI call waits for Valkey.
- Valkey stores only counters, user ids, IP addresses (one minute) and provider names. Never document text, questions,
  emails in clear text, or keys.

## 6. Settings

`S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `REDIS_URL`.
Compose supplies local values, so `docker compose up --build` still works with no extra setup. `UPLOAD_DIR` is used only
by the move step.

## 7. Not in this phase

- **Running two API copies.** Startup recovery and the worker still assume one process. Phase 2 removes that.
- BullMQ, outbox, separate worker, virus scan (phase 2). Shared AI quota (phase 3).
- Direct browser-to-storage uploads: no gain at 10 MB, and they would skip the type check.
- Phase 2 note: BullMQ 6 can run on Valkey or on Postgres. That choice is made in the phase 2 spec.

## 8. Done when

1. All existing API tests pass, with storage tests against a real RustFS and limit tests against a real Valkey.
2. The owner's current files are all copied and verified; every existing PDF opens.
3. Upload, preview (with range request), new version, delete version, delete document, delete folder and delete account
   are checked in Docker, and the bucket is empty for the deleted items.
4. Two app instances in a test share one limit and one Find all lock.
5. Two visitors have separate login limits through the real web container, and a spoofed header gives no extra attempts.
6. Stopping Valkey: login, upload and chat still work. Stopping RustFS: chat works, upload returns 503, and a queued
   document finishes after it returns.
7. A file uploaded during a sweep survives.
8. No keys, file names or document text in logs.

## 9. Approved by the owner

| # | What | Recommended |
|---|---|---|
| 1 | Two new containers | RustFS and Valkey |
| 2 | Three new packages | As in section 2 |
| 3 | When Valkey is down | Fall back to per-process limits, keep the app up |
| 4 | API port 4000 only on this computer | Yes |
| 5 | Remove the old upload volume after checking | Yes, asked again at that moment |
| 6 | `REQUIREMENTS.md` changes | §2: add S3-type storage and Valkey to the stack, and take **Redis** off the "not used" list (BullMQ stays there until phase 2). §6.1: files go to the bucket. §6.2: "Every 2s" becomes "when woken, and every 15 s as a backup"; the sweep covers the bucket. §5: login limit is per visitor, counted in Valkey. §11: the new settings from section 6 |
| 7 | `RULES.md` changes | §10: allow the three packages. §8: tests use a real RustFS and Valkey, like Postgres |

## 10. Who builds what

Same folder and branch, split by file. Agents write code and tests; the lead reviews, tests, commits and merges.

| Work | Who |
|---|---|
| Storage module, parsers, routes, sweep, move step, compose, their tests | Sonnet |
| Valkey client, limits, proxy trust, lock, provider health, their tests | Gemini Helium (xhigh) |
| Contracts, security review, failure tests, live check, merge into `feat/master` | Claude (lead) |
