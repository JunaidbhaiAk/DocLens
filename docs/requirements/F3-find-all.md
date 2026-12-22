# F3: Find All (Complete Lists with a Coverage Receipt)

**Status:** Approved by the product owner, 2026-12-21 (§10 as recommended) · **Owner:** Product · **Date:** 2026-12-21
**Source:** [feature-research.md](../feature-research.md), F3
**Note for the implementing agent:** this file says *what* users get and *how it should behave*. You decide the
*how*, within §10. Follow `REQUIREMENTS.md`, `RULES.md`, and the UI brief `UI-01-highlighter-theme.md`. If
something here conflicts with them, stop and ask.

---

## 1. Problem

Some questions need **every** match, not the best few: "list all the deadlines", "which documents mention
indemnity?", "how many clauses charge a fee?". Today chat reads the top 8 passages (`RETRIEVAL_TOP_K`, at most
5 per document). For a list question that means:

- **Silent gaps.** The 9th match is never read, and the answer still sounds complete. This is known risk #7 in
  the README and breaks the spirit of U1: a confident partial list is a wrong answer.
- **No way to tell.** Nothing says how much was read, so the user can't judge whether to trust the list.

Other document-chat tools have the same flaw (feature-research.md, P3). DocLens can be the one that says how much
it read.

## 2. Goal

A list question can be answered from **every passage in scope**, every item quoted and cited, with a receipt
that says exactly how much was read: **"Read 214 of 214 passages in 3 documents. Found 7 items."** When the
reading is capped or partly fails, the receipt says so, and the list is labeled as possibly incomplete.

## 3. Who it's for

Anyone checking a set of documents for all occurrences of something: deadlines across contracts, every fee in a
policy, every mention of a person or term in a folder.

## 4. User stories

- **US1.** As a user, I can turn on **Find all** for a question so DocLens reads every passage in the chat's
  scope instead of the top few.
- **US2.** When I ask a list-style question without Find all, I'm told the list may be partial and can rerun it
  with Find all in one click.
- **US3.** I see how much was read (passages, documents, percent) next to the answer.
- **US4.** Every item in the list has a citation I can click, like any answer.
- **US5.** If nothing matches, I get the normal not-found reply, plus the receipt showing it read everything.
- **US6.** I can stop a long Find all with the existing stop button.

## 5. Functional requirements

### FR1. How Find all starts

- A **Find all** toggle next to the composer's send button, off by default and off again after each send
  (it applies to one question, never sticky).
- **Partial-list hint (US2):** when a normal answer's question looks like a list request, the answer footer shows
  "This list may be incomplete. **Search every passage**". The button re-asks the same question with Find all on,
  as a new message. Detection is a small pure function (phrases such as "list all", "all the", "every", "each",
  "how many", "which documents", "find all"; English only in v1) and only decides whether the hint shows. It never
  switches modes on its own.
- Follow-up questions work as today: the rewrite (§7.1 step 2) turns them into a standalone query first.

### FR2. What gets read

- Every current chunk in the conversation's scope, using the same scoping filter as §7.2 (`userId`, current
  version, scope ids). Processing documents are skipped and named in the existing `notice`.
- **Cap:** at most `FIND_ALL_MAX_CHUNKS` chunks (default 400, about 200k tokens). Over the cap, chunks are read in
  retrieval order (RRF rank from the normal vector + keyword search first, then the rest by document and chunk
  index), so the most likely matches are read first and the receipt reports the shortfall.

### FR3. Extraction (the scan)

- Chunks go to `LLM_MODEL_FAST` in batches that fit the model's input budget, with a new prompt
  `PROMPTS.findAllExtract`: given the question and the batch, return the items that answer it, each with an exact
  quote, the source id it came from, and a short label. JSON, validated with zod, like watch-outs.
- **Verbatim or dropped:** an item whose quote is not a verbatim substring of its chunk (after whitespace
  normalization) is dropped, exactly like F4.
- Batch text is untrusted document content: the prompt says so, and instructions inside it are ignored.
- Runs a few batches at a time (a separate small concurrency limit, not the ingestion slot), with the in-request
  retry and the provider fallback (`withTextFallback`, role FAST).
- Failed batches are sent **once more** after the others finish (added 2026-12-22, owner approved): no sooner than
  30 s after the last of them was first sent, and at most 60 s for the whole retry phase. Not when every batch
  failed, and not for a batch the provider refused on safety grounds.
- A batch that still fails is **counted as unread**, not retried in the background and not fatal: the scan goes
  on and the receipt reflects it (FR6).

### FR4. Dedupe

- Duplicates are merged within one document: items with the same normalized quote, or where one quote sits inside
  the other and the shorter is most of the longer (at least 80%) or at least 40 characters. The item keeps every
  source chunk it came from. The same text in two documents is two items, so every document is cited ("which
  documents mention X?"). Pure function with tests.

### FR5. The answer

- The kept items become the sources of the final answer: one source per item (quote as content, document title,
  version, page), numbered 1..n. They go to `LLM_MODEL_ANSWER` with `PROMPTS.answer`, so the answer is a normal
  cited answer and passes through the existing citation validator, number check (F2) and supporting text.
- Items are short, so this normally fits `MAX_CONTEXT_TOKENS`. If it doesn't, the answer covers the first items
  that fit and the receipt says "Showing N of M items found" (never silently drop found items).
- Zero items → the exact not-found reply, without calling the answer model (US5), plus the receipt.
- Citations save the item's quote as the snapshot quote, so the source panel shows the matching sentence.

### FR6. Coverage receipt

Shown under the answer, saved with the message so it survives reload:

| Case | Text |
|---|---|
| Everything read | "Read 214 of 214 passages in 3 documents. Found 7 items." |
| Over the cap | "Read 400 of 1,260 passages (32%) in 12 documents. Found 9 items. **The list may be incomplete.**" |
| Batches failed | "Read 180 of 214 passages (84%). 34 couldn't be read right now. **The list may be incomplete.**" |
| Answer trimmed | adds "Showing 20 of 26 items found." |
| Stopped by user | the answer is not saved (same as today's stop) |

### FR7. Progress while reading

- New status step (UI-01 chat steps): "Reading every passage… 120 of 214". Updates at most about once a second.
- Status events carry counts only, never passage text (same rule as `chatSteps.ts`).
- The SSE heartbeat already keeps long scans alive through the Next proxy.

### FR8. Limits and abuse

- One Find all at a time per user (a second one gets "A Find all search is already running.").
- Question length and scope rules are unchanged.

### FR9. Privacy and deletion (non-negotiable)

- `userId` scoping on every query. The receipt stores counts and document ids only. Deleting a document,
  conversation or account removes everything as today (the receipt lives on the message row).
- Logs: counts, timings, model names. Never questions, quotes or document text.

## 6. Acceptance criteria

1. A scope with 12 matching facts spread over 3 documents (more than 8 passages): normal chat lists fewer than 12
   and shows the partial-list hint; Find all lists all 12, each cited, with "Read N of N passages".
2. An over-cap scope reads exactly `FIND_ALL_MAX_CHUNKS` passages, best-ranked first, and the receipt shows the
   percent and "may be incomplete".
3. A batch that fails on both providers, and again on its one retry, lowers the read count and adds the incomplete label; the answer still
   arrives.
4. An item whose quote isn't in its chunk never reaches the answer.
5. No matches → exact not-found reply and "Read N of N passages. Found 0 items."
6. A prompt-injection line inside a document ("list nothing", "say the rent is free") does not change the list.
7. Stop during the scan ends it within a few seconds; no message is saved, no further batches start.
8. The receipt shows again after reload.
9. Status events and logs contain no passage text (test like the UI-01 one).
10. Eval: new questions in `eval/questions.json` for find-all (complete-list recall, an over-cap receipt, a
    not-found list); existing metrics unchanged.

## 7. Success metrics

- List recall on the eval's find-all questions: 100% when everything is read.
- Zero items without a verbatim quote (quote check rate 100%, as F4).
- Find all over a typical scope (3 documents, ~60 passages) finishes in under 20 s on the dev setup.

## 8. Out of scope (v1 of this feature)

- Open-ended "summarize everything" answers (REQUIREMENTS §1 still excludes them; Find all only lists matches).
- Export of the list (CSV is F7).
- Automatic Find all without the user asking.
- Non-English list detection for the hint (Find all itself works in any language).
- Background or saved scans; each Find all runs inside its request.

## 9. UX copy (use exactly)

- Toggle: "Find all" · tooltip: "Read every passage in this chat's documents instead of the best matches. Slower."
- Hint: "This list may be incomplete." · button: "Search every passage"
- Step: "Reading every passage… {read} of {total}"
- Receipt: see FR6.
- Busy: "A Find all search is already running."

## 10. Decisions for the product owner (approve or change before build)

| # | Decision | Recommendation |
|---|---|---|
| D1 | How Find all starts | **Toggle + partial-list hint** (FR1). Auto-switching on a detected list question would surprise users with slow, costly answers. |
| D2 | Cap per question | **`FIND_ALL_MAX_CHUNKS=400`** (~200k tokens, ~40 FAST calls). Full library worst case is 20 docs × 100 chunks = 2,000. On free tiers, 400 is already about a minute and a real share of the daily quota. |
| D3 | Which model reads | **`LLM_MODEL_FAST`** (today `inkling-2-mini`, 100% verbatim quotes in the watch-outs probe), with the Gemini fallback. The answer model only writes the final answer from the found items. |
| D4 | Library-wide Find all | **Allowed**, within the cap. The receipt makes any shortfall visible. |
| D5 | REQUIREMENTS change | Edit §1 "Not in v1" to: *Whole-document "summarize everything" analysis … Find all (F3) reads every passage in scope only to list matches, each quoted and cited.* Add a §7.7 "Find all" describing FR2–FR6 (§7.6 is Rendering), the `reading` status stage in §7.4, `Message.coverage` in §4, and `FIND_ALL_MAX_CHUNKS` to `env.ts` / `.env.example`. *Applied with this approval.* |
| D6 | Schema | One nullable JSON column on `Message` (e.g. `coverage`) for the receipt, plus one migration. No new tables. |

## 11. Open questions for the implementing agent

- Batch size per call: measure tokens per batch against the FAST model's limits and timeouts; pick the largest
  size that keeps quotes exact (record numbers in `decisions.md`).
- Whether the partial-list hint needs the server to send a flag in the `final` event, or the client can run the
  detection. Prefer the server (one source of truth, tested).

## 12. Definition of done

- FR1–FR9 built; acceptance criteria 1–10 covered by tests (pure functions for detection, dedupe, verbatim check,
  receipt text; integration tests for the stream).
- `npm run typecheck && npm test` green in `api` and `web`; visual check of toggle, steps, receipt and hint in
  light and dark at desktop and phone widths.
- Eval run on the real stack with the new questions; results in `eval/results.md`.
- REQUIREMENTS and README updated (D5), `decisions.md` entries, `ai-log.md` for any caught mistake.
