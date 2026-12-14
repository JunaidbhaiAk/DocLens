# F2: Verified Answers (Number Check + Exact Source Highlight)

**Status:** Ready to build · **Owner:** Product · **Date:** 2026-12-14
**Source:** [feature-research.md](../feature-research.md), F2
**Note for the implementing agent:** this file says *what* users get and *how it should behave*. You decide the
*how*. Follow `REQUIREMENTS.md` and `RULES.md` as usual. If something here conflicts with them, stop and ask.

---

## 1. Problem

DocLens already cites every claim. Users still have two problems:

1. **"Is this number right?"** The AI can cite the right passage and still copy a number wrong, or do the math
   wrong (README Known Risk #1). In leave days, prices, premiums, and deadlines, one wrong digit is the kind of
   error that hurts people. Today the only way to catch it is to read the source yourself.
2. **"Where exactly does it say that?"** A citation opens the right page, but the user still has to read the
   whole page to find the sentence. The "quote" shown in the source panel is just the start of the passage,
   which often isn't the part that backs the claim.

Research (see feature-research.md, P2): users of AI document tools report wrong page citations and invented
details. Every independent test found mistakes. Universities tell people to always check the original. Users
have learned not to trust AI answers, so they re-check everything, and that cancels the time saved.

## 2. Goal

Make checking an answer take **seconds, not minutes**, and catch number mistakes **before** the user relies on
them.

> One-line pitch: *"DocLens checks every number against your document and shows you the exact line it came
> from."*

## 3. Who it's for

| Persona | Situation | What they need |
| ------- | --------- | -------------- |
| **Priya, HR manager** | Answers staff questions from a 60-page benefits handbook | Be sure "15 days" really says 15 before telling 200 people |
| **Arjun, freelancer** | Checks contract payment terms and amounts | Spot a wrong amount or a wrong total right away |
| **Meera, homeowner** | Reads her insurance policy for a claim | See the exact clause, not a whole dense page |
| **Rahul, analyst** | Pulls figures from reports with tables | Trust the totals the AI calculated |

## 4. User stories

| ID | As a… | I want… | So that… |
| -- | ----- | ------- | -------- |
| US1 | user reading an answer | to see at a glance whether every number in it was found in my documents | I know whether I can rely on it without checking |
| US2 | user | any number that wasn't found in the cited source to be clearly marked | I check only that number, not the whole answer |
| US3 | user asking for a total or difference | DocLens to check the math the AI shows | a wrong calculation doesn't slip through |
| US4 | user who clicks a citation | to see the exact sentence or table row that supports the claim | I don't have to read the whole passage |
| US5 | user who opens the PDF from a citation | the supporting text highlighted on the page, with the page scrolled to it | I can confirm it in one glance |
| US6 | user whose PDF page is scanned or a complex table | to be told plainly when the exact text can't be highlighted | I'm never misled by a missing or wrong highlight |
| US7 | user who deletes a document | the supporting text shown for its citations to be gone too | my "delete means gone" expectation (U6) still holds |

## 5. Functional requirements

### FR1. Number check on every answer

- **FR1.1** Every number in an answer is checked against the passages that the answer cites. A number counts as
  **verified** if it appears in a cited passage.
- **FR1.2** "Number" includes amounts (₹28,12,500, $5,000), plain figures (15), decimals (2.5), percentages (20%),
  and the numeric parts of dates (2024, 05). Currency symbols, units, and spacing don't matter: "₹ 5,000",
  "5000", and "5,000 INR" all match.
- **FR1.3** Number formats must match by value, not only by look. Indian grouping (28,12,500), international
  grouping (2,812,500), and European style (2.812.500 or 2,5) all count as the same value as the source.
- **FR1.4** A number must be found in a passage that **this part of the answer** cites. A sentence that cites [1]
  is checked against [1], not against [3]. Parts of the answer with no citation (for example "Here's what I
  found:") are checked against all passages the answer cites.
- **FR1.5** These are **not** checked, and are never flagged: citation markers like [1], list numbering (1., 2.),
  and numbers that appear in the cited document's title or section name.
- **FR1.6** Not-found answers, error answers, and redacted answers are not checked.

### FR2. Calculation check

- **FR2.1** The AI is already allowed to show simple math (e.g. "7,500 × ₹375 = ₹28,12,500"). When the answer
  shows a calculation with `=`, DocLens recomputes it.
- **FR2.2** The result counts as **verified** if every input number is verified (FR1) **and** the math is correct
  (rounded to the decimal places shown).
- **FR2.3** Wrong math is flagged as **"Calculation doesn't add up"**, separately from "not found in source".
- **FR2.4** Supported operations: add, subtract, multiply, divide. Anything else (percent-of, averages written in
  words) is treated as a regular number and is flagged if not in the source. This is acceptable. See §8.

### FR3. Never delete, always flag

- **FR3.1** Unverified numbers are **flagged, not removed**. The answer text stays exactly as generated and
  validated.
  *Why:* the check works on matching text, so it will sometimes miss a correct number written differently
  ("1.5 million" vs "1,500,000"). Removing text on a false alarm would destroy correct answers. Flagging keeps the
  user in control. Record this in `docs/decisions.md`.
- **FR3.2** The check must not make answers slower in a way users notice, and must **not add any AI calls**
  (no extra cost per question).

### FR4. Verification badge (answer footer)

Shown next to the existing "From N passages in M documents" line:

| Situation | Badge text | Style |
| --------- | ---------- | ----- |
| All numbers verified | **✓ All 6 numbers found in sources** | neutral / green |
| Some not verified | **⚠ 2 of 6 numbers not found in cited sources** (opens a short list, see FR5) | amber |
| A calculation is wrong | **⚠ 1 calculation doesn't add up** (combined with the above if both) | amber |
| Answer has no numbers | no badge | — |
| Older answers (before this feature) | no badge | — |

The badge must be readable by screen readers (not icon or colour only).

### FR5. Flagged-number details

- **FR5.1** Clicking the amber badge shows a short list. Each item has the number, a short excerpt of the
  sentence it's in, the reason ("Not found in cited source [2]" or "Calculation doesn't add up: we get
  2,812,000"), and a link to that citation's source.
- **FR5.2** Where the flagged number is unambiguous in the answer text (it appears only once), it also gets a
  subtle inline mark (dotted amber underline) with a tooltip giving the reason. If the same number appears
  several times, show it only in the list, so a verified copy is never wrongly marked.
- **FR5.3** Copying the answer (existing Copy button) copies plain text without flags.

### FR6. Supporting text in the source panel

- **FR6.1** For each citation, DocLens picks the **sentence(s) or table row(s)** in the cited passage that best
  match what the answer said with that citation. Numbers the answer used count most.
- **FR6.2** The source panel shows a **"Supporting text"** block at the top, highlighted, followed by the
  surrounding passage as context (replacing today's "first 300 characters" behaviour when they differ).
- **FR6.3** For tables, the supporting text is the matching row(s) with the table's header row, so the values
  still make sense.
- **FR6.4** If nothing clearly matches, show the passage as today, with no "Supporting text" block. Never show a
  guess as if it were the match.
- **FR6.5** Works for **all** file types (PDF, DOCX, TXT, MD).

### FR7. Highlight in the PDF

- **FR7.1** "Open at page X" opens the PDF with the supporting text **highlighted** on the page and scrolled into
  view.
- **FR7.2** If the citation covers a page range, look on each page in order and open the first page where the
  text is found.
- **FR7.3** If the exact text can't be located (scanned page, page transcribed from an image, complex table), open
  the cited page as today and show a clear one-line note: **"Couldn't highlight the exact text on this page.
  The supporting text is shown in the source panel."**
- **FR7.4** A wrong highlight is worse than none. Highlight only when the match is confident. Partial matches
  are fine only if the highlighted part is genuinely part of the supporting text.
- **FR7.5** The highlight must be safe. Document text is untrusted (as everywhere in DocLens) and must never be
  able to inject anything into the page.
- **FR7.6** Highlight colour must be readable in light and dark mode and meet AA contrast. It must not depend on
  colour alone for screen-reader users: the note in FR7.3 or a "Highlighted on page X" status line covers this.

### FR8. Privacy and deletion (non-negotiable)

- **FR8.1** Supporting text is document content. It follows every existing deletion rule: when a document or
  version is deleted, it is removed together with the citation's quote (U6, REQUIREMENTS §8).
- **FR8.2** Account deletion removes it with everything else.
- **FR8.3** None of the new information (numbers, supporting text, flags) is ever logged (RULES §0.3).
- **FR8.4** User isolation is unchanged. Nothing new can be seen across users.

## 6. Acceptance criteria

Each criterion must be covered by an automated test or the eval.

| # | Given | When | Then |
| - | ----- | ---- | ---- |
| AC1 | Handbook says annual leave is "15 days" | Answer: "Annual leave is 15 days [1]." | Badge: ✓ All 1 numbers found. No flags. |
| AC2 | Handbook says "15 days" | Answer says "18 days [1]" | Badge: ⚠ 1 of 1 not found. "18" listed as not found in [1], with inline underline. Answer text unchanged. |
| AC3 | Source [1] has 7,500 and source [2] has ₹375 | Answer: "7,500 [1] × ₹375 [2] = ₹28,12,500" | All verified, including the result. |
| AC4 | Same sources | Answer: "7,500 × ₹375 = ₹28,00,000" | Flag: "Calculation doesn't add up: we get 28,12,500". Inputs verified. |
| AC5 | Source says "2,812,500" | Answer says "28,12,500" | Verified (same value). |
| AC6 | Sentence cites [1]. The number exists only in [2], which another sentence cites | — | Flagged (FR1.4). |
| AC7 | Answer has a numbered list and markers [1][2] | — | List numbers and markers are never checked or flagged. |
| AC8 | Answer is "I couldn't find this in your documents." | — | No badge, no check. |
| AC9 | Citation to a text PDF page | User clicks "Open at page 4" | PDF opens at page 4 with the supporting sentence highlighted and in view. |
| AC10 | Citation to a scanned or transcribed table page | User opens the PDF | Page opens, no highlight, FR7.3 note shown. |
| AC11 | Citation to a table row | User opens the source panel | "Supporting text" shows the matching row plus the header row. |
| AC12 | Citation from a DOCX | User opens the source panel | "Supporting text" shown. No PDF button change. |
| AC13 | Document with cited answers | User deletes the document | Answers redacted as today. Supporting text gone from the database. |
| AC14 | A message saved before this feature | User opens the old chat | Renders as before: no badge, no errors. |
| AC15 | Document text contains HTML or script-like text | Its passage is highlighted in the PDF | Shown as plain text. Nothing executes. |
| AC16 | Hindi question, answer with Western digits | — | Numbers checked normally. |

## 7. Success metrics

Measured with the existing eval (`eval/run-eval.ts`). Add to `eval/results.md`.

| Metric | Target |
| ------ | ------ |
| **False alarms:** correct eval answers with any number flagged | ≤ 5% of answers (ideally 0 of 19) |
| **Catch rate:** seeded wrong answers (add ~10 test answers with one altered number or wrong total) that get flagged | 100% |
| **Highlight found:** citations to text (non-scanned) PDF pages where the highlight is shown | ≥ 80% |
| **Wrong highlights:** highlights on text that is not the supporting text (manual spot check of 20) | 0 |
| Extra AI calls per question | 0 |

## 8. Out of scope (v1 of this feature)

- Numbers written as words ("fifteen", "twice"), and month or day names: not checked.
- Scale words ("1.5 million", "2 lakh", "3 crore") are not converted. They may be flagged (false alarm, accepted
  under FR3.1).
- Percent-of, averages, and multi-step formulas without an explicit `=`.
- Checking non-number facts (names, yes/no claims). Possible later with an AI check, but that adds cost.
- Highlighting inside DOCX/TXT/MD previews (they have no page viewer. The source panel covers them).
- Re-checking old messages retroactively.
- Non-Western digit systems (e.g. Devanagari ०-९).
- Any change to how answers are generated or to the not-found gate.

## 9. UX copy (use exactly)

| Where | Text |
| ----- | ---- |
| Badge, all verified | `All {n} numbers found in sources` |
| Badge, some missing | `{k} of {n} numbers not found in cited sources` |
| Badge, bad math | `{c} calculation doesn't add up` / `{c} calculations don't add up` |
| Flag reason, missing | `Not found in cited source [{marker}]` (or `…in cited sources` when several) |
| Flag reason, math | `Calculation doesn't add up: we get {value}` |
| Source panel heading | `Supporting text` |
| PDF status, found | `Highlighted on page {p}` |
| PDF status, not found | `Couldn't highlight the exact text on this page. The supporting text is shown in the source panel.` |

Use singular wording when n = 1 ("1 number").

## 10. Decisions already made (don't re-open)

1. Flag, never remove (FR3.1).
2. No extra AI calls. The check is deterministic.
3. A number must be backed by the citation of its own sentence (FR1.4), not just anywhere in the answer.
4. No highlight is better than a wrong highlight (FR7.4).
5. Old messages are not backfilled.

## 11. Open questions for the implementing agent

Ask the human before building if any of these come up (RULES §9):

- Storing supporting text and verification results needs a **database schema change**. This spec approves it.
  Keep it minimal and make sure deletion scrubs it (FR8).
- If the highlight can't be done safely with the existing PDF library, stop and propose an alternative. Don't
  add a dependency without approval.

## 12. Definition of done

- [ ] Every FR is implemented. AC1–AC16 are covered by tests or the eval.
- [ ] Eval re-run, §7 metrics recorded in `eval/results.md`.
- [ ] `docs/decisions.md` updated (flag-not-remove, matching rules).
- [ ] README "Known Risks" #1 updated to mention the number check.
- [ ] Typecheck and tests green in api and web. RULES §13 checklist met.
