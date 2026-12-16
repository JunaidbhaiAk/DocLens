# Feature Research: What to Build Next

Research date: 2026-12-14. Goal: find problems people hit when working with documents (by hand, or with
chat-with-PDF tools) and pick features that solve them in a way that fits DocLens's promise:
**refuse rather than guess, cite everything, keep it private.**

## 1. What DocLens is today

Private document Q&A on RAG. Upload PDF/DOCX/TXT/MD, ask in plain language, get answers where every claim
cites a passage (`[n]`, checked server-side). Explicit versions (only the current version answers), hard
deletes with answer redaction, auto overview per document, folders, scoped chats.

Strengths competitors lack: server-side citation validation, a not-found gate, version-aware retrieval, and
redaction on delete.
Known gaps (README "Known Risks"): top-k can't answer "across all pages" questions (#7), and the model can
cite the right passage and still misread it (#1).

## 2. Problems people face (research)

| # | Problem | Evidence |
| - | ------- | -------- |
| P1 | Time lost looking for information | Atlassian State of Teams 2025: ~25% of time, ~9–10 h/week spent searching. Elastic: 54% spend more time digging for documents than on email. |
| P2 | AI answers can't be trusted: wrong pages, invented details, users must re-check | Reviews of AskYourPDF / PDF.ai report citations to the wrong page and wrong answers. Smallpdf and Practical Ecommerce tests: every tool made mistakes. Universities tell researchers to always check the original. |
| P3 | "List all / how many / compare across chapters" fails quietly | Top-k returns the k most similar chunks and misses list items. Raising k pulls in near-duplicates. EnterpriseRAG-Bench: one missed document makes counts and lists wrong. |
| P4 | Comparing versions by hand is slow and misses small, important edits | One word ("shall" vs "may") moves risk. A redline can carry 100+ changes. Teams work from the wrong draft. Word compare breaks on PDFs. |
| P5 | People don't read fine print and get surprised | 39% don't read home insurance, 52% skip car policy details, 38% of renters skip the lease (YouGov/Paymentshield). ~1/3 paid an exit penalty they didn't know about. Virginia Law Review 2026: exclusions that narrow broad coverage are the most misread part. |
| P6 | Dates and obligations kept in spreadsheets go stale; renewals get missed | Manual entry errors 1–4% (vendor-cited). Misread expiry dates. Spreadsheets don't alert anyone; they're wrong once a policy renews. |
| P7 | Conflicting or outdated copies of the same policy | Policies scattered across drives and email. Copies drift. New hires get conflicting answers. Outdated policies create legal exposure. |
| P8 | Pulling the same fields out of many documents by hand | Same vendor sources as P6: retyping coverage, amounts, and dates into sheets. |

## 3. Features that solve them

Ranked by (problem size × how unique it is × how well it fits the current architecture) ÷ effort.

### F1. "What changed" on every new version + stale-answer alerts (P4, P7) — Top pick

**Why unique:** Diff tools show text changes. Chat tools ignore versions. Nobody tells you *which of your
earlier answers are now wrong*. DocLens already has versions and citation snapshots, so it can.

- **Change summary:** when v2 finishes embedding (before the swap, v1 chunks still exist), match chunks by
  `sectionPath` and compare content. Send only the changed sections to the fast model → "Annual leave: 10 → 15
  days (p.4)", each line cited to v1 and v2 pages. Store as JSON on `DocumentVersion` (e.g. `changeSummary`).
  Show it on the Versions tab and in the "new version live" toast.
- **Stale answers:** `MessageCitation.versionId` already records which version an answer cited. Answers whose
  citations point to a superseded version get a banner "Based on v1. v2 is live." with a **Re-ask on v2**
  button that shows old vs new answer side by side.
- **Effort:** M. One JSON column, a pure diff function (testable like `chunker.ts`), one prompt, a UI badge.

### F2. Number & quote check + exact highlight in the PDF (P2) — Strengthens U1

**Why unique:** Competitors show a page. DocLens can *prove* the numbers and point to the exact sentence.

- **Deterministic number check:** in `citations.ts`, every number, date, or amount in an answer sentence must
  appear verbatim in at least one cited chunk. If not, flag the sentence ("number not found in source") or drop
  it. Pure function, no LLM, directly targets README risk #1.
- **Highlight:** `react-pdf` `customTextRenderer` marks the cited quote on the page, so checking an answer takes
  one glance instead of reading the whole page.
- **Effort:** S–M. Pure function + tests. Frontend renderer tweak.

### F3. "Find all" mode with a coverage receipt (P3)

**Why unique:** Other tools return a confident but partial list. DocLens would say how much it read.

- Detect listing intent ("list all", "every", "how many", "which documents…") or offer a toggle.
- Instead of top-8, scan **every** chunk in scope in batches with the fast model ("extract matching items, quote
  them"), dedupe, then answer with citations. Caps already exist (`MAX_CHUNKS_PER_DOC=100`,
  `MAX_DOCS_PER_USER=20` → at most 2,000 chunks).
- Footer: **"Read 100% of 214 passages in 3 documents. Found 7 items."** If capped: "Read 60%. List may be
  incomplete."
- **Note:** this extends the "no whole-document analysis in v1" scope. Record the decision in
  `docs/decisions.md`. **Effort:** M–L.

### F4. Fine-print scan: "What could bite me" (P5)

- Extra section in the overview: exclusions, penalties, auto-renewal, notice periods, termination fees,
  obligations on *you*. Each item cited to its page. Prompt asks for direct quotes and runs through the same
  citation validator (no citation → item dropped).
- Also flags "broad coverage narrowed later by an exclusion": link the coverage clause to the exclusion that
  limits it.
- **Effort:** S. Prompt + zod schema extension + UI card.

### F5. Key dates & obligations timeline (P6)

- At ingestion, extract dated items (renewal, expiry, payment due, notice deadline) with page citations.
- `/dates` page: one timeline across all documents. **Export `.ics`** so reminders live in the user's own
  calendar (no email infrastructure needed, which v1 lacks).
- New version replaces its dates (same swap transaction). Delete removes them (same hard-delete rule).
- **Effort:** M. New table, extraction prompt, a page, an ics endpoint.

### F6. Conflict detector across documents (P7)

- The answer prompt already says "if sources disagree, say so". Make it proactive: when a document becomes
  ready, compare its key facts (from F5/F4 extraction or the overview) with other documents in the same folder.
  Show "Handbook says 15 days [1], HR FAQ says 12 days [2]" on both documents.
- **Effort:** M. Best built after F4/F5, since it reuses their extracted facts.

### F7. Extraction grid: many documents × chosen fields → table (P8)

- User picks columns ("premium, deductible, expiry"). Each cell is filled from that document and cited; empty
  if not found (never guessed). Export CSV.
- Reuses F3's scan engine. **Effort:** L. Do after F3.

### Smaller wins

- **Not-found with nearest passages:** "Not found. Closest I found: …[1]". Helps rephrasing without breaking U1.
- **Plain-language toggle:** "Explain simply", same citations. Cheap help for legal and insurance jargon.

## 4. Recommended order

1. **F2** (S–M): cheapest, makes the core promise harder to break.
2. **F1** (M): the most distinctive feature, built on what DocLens already has.
3. **F4** (S): big user value for personal documents (insurance, leases).
4. **F3** (M–L): fixes known risk #7. Then F5 → F6 → F7.

All of these keep the existing rules: `userId` scoping, cited-or-dropped, hard delete covers new tables, document
text treated as untrusted in every new prompt.

## Sources

- Atlassian / ITPro, time spent searching: https://www.itpro.com/business/business-strategy/digital-hide-and-seek-workers-are-wasting-hundreds-of-hours-a-year-sourcing-the-information-they-need-to-carry-out-their-role
- Elastic survey: https://www.elastic.co/blog/finding-business-critical-files-is-a-top-challenge-for-workers-better-search-is-the-answer
- Slite enterprise search survey 2026: https://slite.com/learn/enterprise-search-survey-findings
- AskYourPDF alternative review: https://www.pdnob.com/alternative/askyourpdf.html
- PDF.ai reviews: https://www.producthunt.com/products/pdf-ai/reviews
- Smallpdf AI accuracy study: https://smallpdf.com/blog/ai-document-accuracy-study
- Practical Ecommerce test: https://www.practicalecommerce.com/?p=1530816
- Hugging Face, inaccurate file reads: https://discuss.huggingface.co/t/completely-inaccurate-results-from-file-read/176825
- Chat with PDF limits (counting, cross-chapter): https://glasp.co/articles/chat-with-pdf
- Listing questions vs top-k: https://towardsdatascience.com/loop-engineering-for-listing-questions-when-the-answer-is-every-passage-not-the-top-one
- EnterpriseRAG-Bench: https://arxiv.org/pdf/2605.05253
- Tables split by chunking (IBM): https://www.ibm.com/think/insights/rag-problems-five-ways-to-fix
- Contract comparison (Harvey): https://www.harvey.ai/blog/ai-contract-comparison
- Contract comparison (DocJuris): https://www.docjuris.com/post/mastering-contract-comparisons-how-to-spot-critical-differences-in-seconds
- Track changes (Draftable): https://www.draftable.com/draftable-legal-blog/how-to-track-changes-in-contracts-during-negotiations
- Unread fine print (Insurance Journal): https://www.insurancejournal.com/news/international/2015/03/03/359091.htm
- Small print costs (Yahoo): https://uk.style.yahoo.com/2017-04-06-77-of-us-don-t-read-the-small-print-and-it-costs-us-dear.html
- Read But Not Understood (Virginia Law Review): https://virginialawreview.org/authors/daniel-schwarcz-brenda-j-cude-kyle-d-logue-german-marquez-alcala/
- Manual insurance tracking costs: https://www.infrrd.ai/blog/hidden-costs-manual-insurance-tracking
- COI spreadsheet limits: https://billyforinsurance.com/resources/coi-tracking-excel-spreadsheet-limitations/
- Spreadsheet false confidence: https://dev.to/robertatkinson3570/your-coi-spreadsheet-is-giving-you-false-confidence-3mha
- Single source of truth: https://blog.jostle.me/blog/single-source-of-truth
- Outdated policies (NAVEX): https://www.navex.com/blog/article/exhibit-perils-outdated-policies/
- NotebookLM limits: https://coursiv.io/blog/notebooklm-limits/
- NotebookLM grounding regression: https://discuss.ai.google.dev/t/critical-regression-gemini-3-1-pro-update-feb-19-completely-broke-notebooklm-s-rag-grounding/126857

Caveat: many sources are vendor blogs. Atlassian, Elastic, and the Virginia Law Review paper are the strongest.
