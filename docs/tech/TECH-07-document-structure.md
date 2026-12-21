# TECH-07: Word and PDF structure (edge-case audit, batch 2)

Status: approved by the product owner, 2026-12-21. Branch `tech/doc-structure` from `feat/master`.
Audience: the coding agent who builds it, and the reviewer.

## Why

Second batch of the 2026-12-16 content-loss audit (batch 1 was TECH-06). These are P1 items: wrong
or missing answers on common business documents. Audit repro files and generator scripts are in
`C:\Users\Ishan\AppData\Local\Temp\claude\c--Users-Ishan-Desktop-New-folder-DocLens\41d844a9-3761-4b69-8d39-03eaafbfb48e\scratchpad\audit\`
(`docx-zoo.docx`, `docx-numbered.docx`, `pdf-owner-encrypted.pdf`, `pdf-twocol.pdf`, `make*.mts`;
`probe.mts` runs parse + chunk with no keys: `DATABASE_URL=x tsx probe.mts <file>`). Committed
fixtures must be **generated** and small (follow `api/test/fixtures/make*.ts` / `docxBuilder.ts`).

## Dependency note (RULES §10, approved with this spec)

F9 and F11 need to read parts of the `.docx` zip that mammoth ignores (`word/header*.xml`,
`word/footer*.xml`, `word/numbering.xml`). `jszip` is already installed as a mammoth dependency.
Declare it as a direct dependency in `api/package.json` (the same major version mammoth uses, so no
second copy). Add it to the RULES §10 api allowlist with "(reading .docx parts mammoth skips)" and add
a one-line `docs/decisions.md` entry. No other new dependency. Parse the XML with a few targeted
regexes or a tiny tokenizer over `w:p` / `w:t` / `w:numPr`. Do not add an XML library.

## Items

### F9: Word headers and footers are dropped (letterheads, company names, references)

mammoth ignores headers and footers by design. Repro `docx-zoo.docx`: the HEADER and FOOTER text is
missing, so "Who sent this?" fails when the letterhead is in the header.

- **Fix (`parseDocx.ts`):**
  - Read every `word/header*.xml` and `word/footer*.xml` from the zip. Extract paragraph text
    (`w:p` → joined `w:t`) and drop empty or duplicate lines (first, even and default headers often
    repeat).
  - Put the header lines at the **top** of the document Markdown, and the footer lines at the
    **end**, each once, as normal paragraphs (no fake headings).
  - Skip page-number fields: lines that are only digits, "Page X of Y", or `PAGE`/`NUMPAGES` field
    results.
- **Tests:** a generated DOCX with a header ("Northwind Supplies Ltd, Company No. 0123"), a footer
  ("Ref: NW-2024-17") and a page-number footer. The header and footer text appear once in the
  chunks; the page number does not.

### F10: Merged table cells shift columns

Repro: a `vMerge`/`gridSpan` table puts values under the wrong header ("Silver (all limits) | 900"
puts 900 under Limit, not Excess).

- **Fix (`normalizeDocxHtmlTables` in `parseDocx.ts`):** expand `colspan` / `rowspan` into repeated
  cells **before** turndown, so every row has the full column count and values stay under their
  headers. Repeat the merged value into each covered cell (a table reader asking about a row needs
  the value present).
- **Tests:** a generated table with one `colspan=2` and one `rowspan=2` gives a Markdown pipe table
  with equal column counts per row, each value under its correct header.

### F11: Word auto-numbering is lost or wrong (clause "2.1" becomes "1.")

Repro `docx-numbered.docx`: "2. Termination" became "# Termination" and "2.1" became "1.", so "What
does clause 2.1 say?" can't match and citations show the wrong numbers.

- **Fix:**
  - Read `word/numbering.xml`: for each `w:num` → `w:abstractNum` level, get `w:start`, `w:numFmt`
    (decimal, lowerLetter, upperLetter, lowerRoman, upperRoman, bullet) and `w:lvlText` (for example
    `%1.%2.`).
  - Walk the document's numbered paragraphs in order through mammoth's `transformDocument`
    (`paragraph.numbering` gives `numId` + `level`), keep counters per `numId`, and reset deeper
    levels when a shallower level increments. `w:lvlOverride` / `w:startOverride` must be honoured.
  - Render the label from `lvlText`, and prefix it to the paragraph text (for example
    `2.1 The tenant may…`). Bullets keep the plain list item.
  - If anything is missing or can't be resolved, fall back to today's output for that paragraph.
    Never invent a number.
- **Tests:**
  - a generated DOCX with a 2-level decimal list (`%1.` / `%1.%2.`), a restart, a letter-format
    level `(a)` and a bullet list. Chunk text contains "2.1" and "(a)" exactly where Word would
    show them;
  - a paragraph with an unresolvable `numId` → unchanged (no number).

### F8: Owner-password PDFs (print/copy restricted) are sent to Gemini blank

pdfjs opens them, so they are not `PDF_ENCRYPTED`. But the single-page PDF built with pdf-lib
(`pdfVision.ts`: `PDFDocument.load(..., { ignoreEncryption: true })` + `copyPages`) copies encrypted
streams it can't decrypt. Repro `pdf-owner-encrypted.pdf`: the page sent to Gemini extracts blank.
The NIM path renders through pdfjs and is fine.

- **Fix:**
  - Detect an encrypted source (pdf-lib `isEncrypted`, or pdfjs encryption info). For such a
    document, skip the pdf-lib page copy: render the page with the existing
    `renderPdfPageToPng`, and send Gemini the **PNG** (`inlineData` `image/png`) instead of
    `application/pdf`.
  - Extend `transcribePage`'s input so the Gemini side can take a PNG (keep the lazy render for
    NIM).
  - Same prompt, same fallback rules (TECH-03).
- **Tests:**
  - a generated owner-password PDF (or the audit's generator logic). With mocked providers, Gemini
    is called with `image/png`, not `application/pdf`;
  - an unencrypted PDF still sends `application/pdf`.

### F5: Two-column layouts are read across the columns

`groupItemsIntoLines` (`parsePdf.ts`) joins items on the same y across the gutter. Repro
`pdf-twocol.pdf`: "LEFT column: The tenant must give RIGHT column: The landlord keeps…". The table
rule needs ≥2 gaps per line, so vision never triggers.

- **Fix:** before grouping into lines, detect a **prose two-column page** and read it column by
  column (left column fully, then right):
  - **Gutter:** a vertical band at least 2× the median character width, centred between 30% and 70%
    of the page width, that no text item crosses on at least 85% of the text lines.
  - **Prose on both sides:** at least 6 lines on each side, **and** an average of at least 25
    characters per side-line. This guard is what keeps invoices, forms and key-value layouts
    ("Total ……… 4,512.80") unchanged: their right-hand values are short.
  - Items that span the gutter (full-width headings or titles) stay above or below in y order: emit
    full-width lines before the columns if they are above them, after if below.
  - Pages already headed to vision are untouched.
- **Tests:**
  - the generated two-column prose page reads the left column then the right;
  - the invoice fixture (`pdf-invoice`-style, label/value) is **unchanged**;
  - a single-column page is unchanged;
  - a full-width title above two columns stays first.
  - **Regression:** extract every `eval/docs` PDF and every committed fixture PDF before and after
    the change; the text must be identical unless the page is detected as two-column. Report the
    diff (expected: none).

## Definition of done

1. Every item's tests above, with generated fixtures.
2. `cd api && npm run typecheck && npm test`; `cd web && npm run typecheck`: green.
3. **Real stack.** Docker Desktop is running; rebuild with
   `env -u GEMINI_API_KEY docker compose up -d --build`, because a stale Windows `GEMINI_API_KEY`
   overrides `.env`. The stack now has a one-shot `migrate` service and an api healthcheck
   (Phase 3). Use your own test user only. Upload the generated or audit repros and show one cited
   answer each:
   - header company name and footer reference;
   - a merged-cell value in its correct column;
   - "What does clause 2.1 say?";
   - the encrypted PDF's page read through vision;
   - a fact from the right-hand column of the two-column PDF.

   **Provider note:** on 2026-12-21 NIM returned errors (400 on embeddings, chat failures) during a
   smoke test. Check provider health first (models list + one tiny call each, keys never printed). If
   a provider is down, say so and complete what the other provider allows. Never fake a result.
4. **Full eval** (`./api/node_modules/.bin/tsx eval/run-eval.ts`): no regression from the TECH-06
   results (23/23, 6/6 incl. Q23, 3/3 follow-ups, F1 3/3, F4 11/11). If a provider outage blocks it,
   report how far it got.
5. One commit per item (F9, F10, F11, F8, F5, docs/eval), conventional messages.

## Verification (2026-12-21, branch `tech/doc-structure`)

**Built as specified, with these differences**

- F11: the installed mammoth exposes only `level` and `isOrdered` on `paragraph.numbering` (no `numId`), so the label is computed from `numbering.xml` and written into `word/document.xml` before mammoth reads it, instead of in `transformDocument`. Counters are kept per list definition (`w:abstractNum`), not per `w:num`, because that is how Word continues a list; a start override restarts it. See `decisions.md`.
- F5: a third guard was added (at least 40% of cased line starts are lower case on each side, i.e. the text flows mid-sentence). The spec's two guards alone reordered a form with long labels and long values. The audit's `pdf-twocol.pdf` has 4 lines per column (spec minimum 6), so it is left unchanged by design; the tests and real-stack check use a generated 8-line two-column page.
- F11 headings: turndown's escaped dot in a heading ("# 2\. Termination") is unescaped so section names read "2. Termination".

**Tests:** `cd api && npm run typecheck && npm test`: 37 files, 258 tests pass. `cd web && npm run typecheck`: clean.

**F5 regression (before/after text-layer extraction):** 32 PDFs, 52 pages: every `eval/docs` PDF (and `v2`), every committed fixture PDF, every audit PDF, and 12 synthetic layouts (invoices, forms, letter, sidebar, bullets, receipt, single column, prose). Result: **no difference** on the `eval/docs` PDFs, the committed fixtures and the audit PDFs. Synthetic: the two real two-column prose pages changed as intended; invoices, forms (short and long labels), letter, sidebar, bullets, receipt and single column are identical. One known case also changed: a synthetic table whose cells are long wrapped sentences with a clear gutter (geometrically the same as two columns of prose).

**Real stack** (own test user, deleted afterwards; NIM chat and embeddings returned HTTP 400 "DEGRADED function cannot be invoked", Gemini models, chat and embeddings returned 200, so every call below was served by Gemini after the 400 fallback: answers by `gemini-3.5-flash`, vision, overview and watch-outs by `gemini-3.1-flash-lite`, vector retrieval on the Gemini column):

| Item | Question | Cited answer |
| --- | --- | --- |
| F9 | Who sent the letter, and what is the reference number? | "sent by the dispatch team at Northwind Supplies Ltd [1]. The reference number is NW-2024-17 [1]." (header and footer text in the chunk; page number absent) |
| F10 | Excess for the Silver plan? | "the excess for the Silver plan (all limits) is 900 [1][2]" (the merged "Silver (all limits)" value is repeated under Limit and Excess, and 900 sits under Excess) |
| F11 | What does clause 2.1 say? | "Clause 2.1 states that either party may end the agreement with 60 days notice [2]." (chunk `2.1 Either party may end this agreement with 60 days notice.`) |
| F8 | Price of the Premium plan (owner-password PDF, table-like page read through vision) | "GBP 89.00 [1]", citing page 1; Gemini received `image/png` (transcribePage, 2.1 s) |
| F5 | What does the landlord do with the deposit? (right-hand column) | "keeps the deposit of 1,800 pounds in a government protected scheme and returns it within ten days ... [1]" |

**Eval** (`eval/run-eval.ts`, results in `eval/results.md`): run 1 was cut short by a Gemini free-tier daily quota (`gemini-3.5-flash`, 20 requests per day, "retry in 1h50m") because NIM is degraded and every answer fell back to it: Q1-Q8, Q11 and Q12 passed (10/23), the rest returned ERROR (quota, not content). Run 2 set `LLM_FALLBACK_MODEL_ANSWER=gemini-3.1-flash-lite` for the api container (a shell override, not committed) and gave: answer accuracy 23/23, not-found precision 6/6 and recall 6/6 (Q23 included), citations 23/23, follow-ups 3/3, F1 what-changed 3/3, supporting-text coverage 29/29. F4 in that run was 6/11: the insurance policy's watch-outs were saved as UNAVAILABLE after a transient Gemini timeout ("Provider marked down", status null), unrelated to the change (its extracted text is identical before and after). A targeted re-upload of `home-insurance-policy.pdf` gave watch-outs READY with 5/5 curated clauses and the roof-limits link, which with tenancy 4/4 and handbook 2/2 from the run is 11/11. The answer model differs from TECH-06 (NIM `nemotron-3-ultra` then), so latency and wording are not comparable.
