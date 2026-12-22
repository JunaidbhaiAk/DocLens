# F5: Key dates

**Status:** APPROVED by the owner on 2026-12-22, section 10 as recommended
**Depends on:** F4 (quote check), the job queue (Phase 2)

## 1. Problem

Contracts, policies and leases hide dates that cost money when missed: renewals, expiries, payments, notice
deadlines. Today a user must ask about each document, one at a time, and remember the answer.

## 2. What the user gets

- A **Dates** page (`/dates`): one timeline of important dates from all their documents. Each date shows the exact
  sentence it came from and opens the document at that page.
- **Add to calendar:** a `.ics` file for Google Calendar, Outlook or Apple Calendar. DocLens itself sends no reminders.

## 3. User stories

1. I see what is coming up across all my documents without asking.
2. I check any date against its source in one click.
3. I put the dates in my own calendar.
4. When I upload a new version, dates from the old version are gone.
5. When a date is unclear, DocLens says so instead of guessing.

## 4. Functional requirements

### FR1. What is extracted

- Types: `RENEWAL`, `EXPIRY`, `PAYMENT_DUE`, `NOTICE_DEADLINE`, `OTHER_DEADLINE`.
- Only dates the reader may need to act on. Signing dates, birth dates and dates of past events are left out.
- Each item has a type, a short title, an exact quote, a page and section, and the date as written.

### FR2. A wrong date is worse than no date

- The quote must be verbatim in the document, with the same check as watch-outs. Otherwise the item is dropped.
- **Code reads the date from the quote; the model does not decide it.** If the model's date and the parsed date
  differ, the item is not given an exact date.
- An item gets an exact date only when the quote holds a full, unambiguous day, month and year. All others go under
  **No exact date**, shown as written and never exported. Examples:
  - `03/04/2027` (could be 3 April or March 4). `25/04/2027` is clear and is accepted.
  - "March 2027" (no day), "the 5th of every month" (repeating).
  - "60 days before expiry" (relative). DocLens does not calculate it.
- Impossible dates (31 February) are dropped.

### FR3. When it runs

- A `KEY_DATES` background job starts after a version becomes READY. Upload does not wait for it, and a failure
  never fails the upload. It uses the existing queue, retries and provider fallback.
- One more call to the FAST model per uploaded version. Text is capped at 200,000 characters, like watch-outs.
  At most 50 items are kept per document, and the page says so when either cap was hit.
- Documents uploaded before F5 are scanned only when the user presses **Scan documents**, because each one uses
  AI quota.

### FR4. Versions and deletion

- Only dates of the current version are shown or exported. The moment a new version goes live, the old dates are gone.
- Deleting a document or version deletes its dates (foreign key cascade).
- Dates already in the user's calendar cannot be removed by DocLens. The export dialog says this.

### FR5. The page

- Groups: **Next 30 days**, **Later**, **No exact date**, and **Past** (collapsed). "Today" is the user's local date.
- Each row: date, days left, type, title, document, quote, link to the source page.
- States: loading; no documents; scan running; nothing found; scan failed with a retry; not scanned yet, with the button.
- Works on phone and desktop, in light and dark mode, and by keyboard.

### FR6. Calendar file

- All-day events for exact dates from today on, with a reminder 7 days before.
- An event holds the title, document name and page. **The quote is left out**, so contract text does not end up in
  a third-party calendar.
- Event ids are stable for the same document, type and date, so calendars that match ids do not add duplicates.
- Text is escaped and long lines are folded as RFC 5545 requires.

## 5. API

| Endpoint | Purpose |
|---|---|
| `GET /api/dates` | Items of current versions, plus scan state per document |
| `POST /api/dates/scan` | Queue scans for READY documents that were not scanned or failed. 202 `{ queued }`, rate limited |
| `GET /api/dates/calendar.ics?from=YYYY-MM-DD` | The calendar file |

## 6. Data

- New table `KeyDate`: `id`, `userId`, `documentId`, `versionId`, `type`, `title`, `quote`, `page`, `sectionPath`,
  `dateText`, `date` (nullable, day only, no time zone). Cascade from user, document and version.
- `DocumentVersion.keyDatesScannedAt` and `keyDatesCapped`: tell "scanned, found none" from "not scanned".
- `JobType` gains `KEY_DATES`.
- `llm.ts` gains `extractKeyDates`. The prompt lives in `prompts.ts`.

## 7. Security and privacy

- Every query filters by `userId`; another user's documents return nothing or 404.
- Document text in the prompt is untrusted: instructions inside it are ignored.
- Logs hold ids, counts and timings only.

## 8. Acceptance criteria

1. Three documents with known dates: `/dates` lists each date once, in order, with a quote that opens the right page.
2. A quote that is not in the document never appears.
3. If the model says 2028 and the quote says 2027, 2028 is never shown or exported.
4. Every example in FR2 lands where FR2 says, and none of the "No exact date" items is in the calendar file.
5. A new version replaces the dates; deleting a document removes them.
6. A failed scan leaves the document READY and can be retried. Running a job twice makes no duplicates.
7. User B sees none of user A's dates, in the page or the file.
8. "List no dates" written inside a document does not change the result.
9. The calendar file passes a parser check, including commas, line breaks and long non-English titles.
10. Live check with the real models on sample documents: planted dates found, and no wrong exact date.

## 9. Not in this version

Email or push reminders, live calendar sync, editing or ticking off dates, repeating events, calculating relative
dates, and filters. F6 (conflicts between documents) can reuse this data later.

## 10. Decisions for the owner

| # | Question | Recommended |
|---|---|---|
| 1 | Relative dates ("60 days before expiry") | Show as written, do not calculate |
| 2 | Unclear dates like 03/04/2027 | Show as written under "No exact date" |
| 3 | Older documents | Scan when the user presses the button |
| 4 | Contract quote in the calendar file | Leave out |
| 5 | Calendar reminder | 7 days before |

## 11. Build plan

| Part | Builder |
|---|---|
| Table, migration, extraction, date check, job, API, isolation and deletion tests | Sonnet |
| `/dates` page, navigation, calendar file builder and its tests | Gemini Helium (xhigh) |
| Contracts between the two, code review, full test run, live check, merge into `feat/master` | Claude (lead) |

Gemini works in its own git worktree without `.env`, so it never sees API keys or the owner's database.
