# TECH-06: Content fidelity (edge-case audit, batch 1)

Status: approved by the product owner, 2026-12-16. Branch `tech/content-fidelity` from `feat/master`.
Audience: the coding agent who builds it, and the reviewer.

## Why

The owner found two "content silently lost" bugs by random testing (TECH-04, TECH-05) and asked for
the product to be "picture perfect". A read-only audit then found 25 more edge cases and reproduced 14
of them on real files. This spec fixes the P0 items and the cheap, high-value P1/P2 items.
**Backlog** (TECH-01 §4.7): F13, F16, F17, F18, F20–F25. **TECH-07 (later)**: F5, F8, F9, F10, F11.

Repro files and generator scripts from the audit are in the scratchpad:
`C:\Users\Ishan\AppData\Local\Temp\claude\c--Users-Ishan-Desktop-New-folder-DocLens\41d844a9-3761-4b69-8d39-03eaafbfb48e\scratchpad\audit\`
(`make*.mts`; `probe.mts` runs parse and chunk with no keys: `DATABASE_URL=x tsx probe.mts <file>`).
Committed test fixtures must be **generated** and small (follow `api/test/fixtures/make*.ts`), never
copies of owner files.

## Items

### F2 (P0): Heading lines are dropped from chunk content

`chunker.ts:125-135`: a heading only goes onto `headingStack` (`sectionPath`). Consecutive same-level
headings keep only the last, and a trailing heading disappears. PDF big-font lines become `##`, so
invoice totals and letterheads vanish. Repro `pdf-invoice.pdf`: "TOTAL DUE: GBP 4,512.80" is in no
chunk, so "What is the total amount due?" returns NOT_FOUND.

- **Fix:**
  - Keep the heading stack for `sectionPath` as today.
  - **Also** put each heading line at the top of the next chunk's content.
  - If a heading arrives while earlier headings are still pending with no text since, or at the end
    of the document, emit the pending heading lines as a TEXT chunk (same page) instead of
    discarding them.
  - Tables keep their caption logic.
- **Test:** the invoice total, consecutive headings, and a trailing heading all appear in chunk
  content. The existing chunker tests still pass; update their expected outputs only where a heading
  is now included, and say which ones.
- **Note for the owner (put it in `decisions.md`):** documents ingested before this fix keep their old
  chunks, so a v2 uploaded later may show heading-only differences in its change summary.

### F1 (P0): Images in Word files break the upload

`parseDocx.ts:33` uses mammoth's default, which inlines images as base64. turndown keeps
`![](data:...)`, so one chunk becomes ~25k tokens. NIM `/embeddings` rejects base64 with 422 ("content
safety"), even a 1.6 KB logo, and the upload FAILS after 3 attempts. The image is never read.

- **Fix:**
  - Pass mammoth a `convertImage` that **never emits base64**. It records each image (content type +
    bytes) and emits a placeholder paragraph `DOCLENS_IMAGE_<n>`.
  - After conversion, read eligible images through the existing vision path:
    - **Eligible:** PNG or JPEG, at least 300×300 px or at least 30 KB (so logos and icons are
      skipped), at most `MAX_VISION_PAGES` per document, in document order.
    - **How:** wrap each image in a 1-page PDF with `pdf-lib` (`embedPng` / `embedJpg`, page = image
      size), then call
      `transcribePage({ pdfBase64, renderPng: () => renderPdfPageToPng(buf, 0) })`.
  - Replace the placeholder with the transcription. Remove placeholders for skipped, unsupported
    (EMF/WMF/SVG/GIF) or failed images.
  - `parseStats` for DOCX: `visionPages` = image ordinals read, `fallbackPages` = failed,
    `visionProviders` counts, plus `skippedImages` count.
- **Tests:**
  - a DOCX with a large image is READY, with the transcription (mocked) in the content;
  - a DOCX with only a small logo is READY, with no vision call and no base64 anywhere in
    markdown/chunks;
  - unsupported image types are dropped.
  - Assert that **no chunk content or embedText contains `data:image`**.

### F3 (P0/P1): Filled PDF form fields are lost

`getTextContent` skips widget annotations. Repro `pdf-form.pdf`: labels without their values.

- **Fix:**
  - In `parsePdf.ts`, read `page.getAnnotations()`. For `Widget` annotations with a non-empty
    `fieldValue` (text and choice fields; checkboxes and radios render as `[x]` when on, skipped when
    off) and `FreeText` annotations with `contents`, create synthetic text items at the annotation
    rect.
  - Feed them into the same line grouping, so each value lands on the line of its label.
  - Don't double-count if the value is also in the text layer (a flattened form).
- **Test:** the generated filled-form fixture has values next to labels; an unfilled form is unchanged.

### F4 (P1): Library-wide chat with one small document still uses the similarity gate

TECH-04 only covers explicit scope (`readyIds` non-empty).

- **Fix:**
  - When the chat is library-wide and **all** the user's ready current chunks total ≤
    `SMALL_SCOPE_MAX_TOKENS`, use the whole-scope path with those document ids.
  - Add a `retrieval.ts` helper (RULES: chunk queries only there; `userId` filter).
  - Otherwise behaviour is unchanged.
- **Tests:**
  - a library chat with 1 small doc and a low-similarity question → model called with the chunk,
    cited answer COMPLETE;
  - a library over the cap → gate unchanged;
  - another user's documents are never included.

### F6 + F7 (P1): Unread scanned pages are silent

- **F6, retry instead of silently empty:** if a vision candidate page fails on both providers with a
  transient error (`shouldFallback`), and its text layer has fewer than 20 non-space characters:
  - **before the last attempt:** throw a retryable `IngestionError("VISION_UNAVAILABLE", …)`. The
    Phase 2 `runAfter` retry handles it; add the code to the pipeline's retryable set.
  - **on the last attempt:** if the document has other content, finish READY and record the page in
    `unreadPages`. If nothing readable remains, FAIL with `VISION_UNAVAILABLE` and the message
    "Scanned pages couldn't be read right now. Please try again later." (not the misleading `NO_TEXT`).
  - The parser needs to know if this is the final attempt: pass it in from the pipeline.
- **F7, tell the user:**
  - Order vision candidates by priority: no-text pages first, then table-like, then image-coverage.
    Keep page order within each group, then apply `MAX_VISION_PAGES`.
  - Record `skippedVisionPages` (over the cap) and `unreadPages` (failed) in `parseStats`.
  - Expose them in the document detail DTO and `web/src/lib/types.ts`.
  - On the document page, show a small notice using the existing banner style, for example
    "Pages 11–12 look scanned and weren't read (limit of 10 per document)" and "Page 3 couldn't be
    read right now (AI service unavailable)". Show nothing when both lists are empty.
  - Light and dark themes.
- **Tests:**
  - candidate priority order;
  - a 12-page scan records `skippedVisionPages` 11–12;
  - both providers transient-fail, not final attempt → retryable error;
  - final attempt with other content → READY with `unreadPages`;
  - final attempt with nothing else → FAILED `VISION_UNAVAILABLE`;
  - web typecheck.

### F12 (P1): Context-limit hard error instead of an answer

`chat.service.ts` returns CONTEXT_TOO_LARGE when sources + question + history exceed
`MAX_CONTEXT_TOKENS`.

- **Fix:**
  - Drop the lowest-ranked sources first. In whole-scope mode, drop from the end of the
    ranked-first list.
  - Then drop the oldest history turns.
  - Build marker ids **after** trimming.
  - Error only if the top source plus the question alone don't fit.
  - Log `trimmedSources` and `trimmedTurns`.
- **Tests:**
  - an over-budget case trims and answers;
  - the impossible case still errors;
  - marker numbering is contiguous after the trim.

### F14 (P2, cheap): Unicode hyphens and ligatures break keyword search

`to_tsvector('simple','co‐pay')` (U+2010) doesn't match `co-pay`, and `ﬁnal` doesn't match `final`.

- **Fix:** a small pure `normalizeText()` applied at ingest (all formats, before chunking) and to
  the search query in retrieval:
  - ligatures `ﬀ ﬁ ﬂ ﬃ ﬄ` → `ff fi fl ffi ffl`;
  - U+2010, U+2011, U+2012, U+2212 → `-`;
  - remove U+00AD;
  - U+00A0, U+2007, U+202F → space.
  - **Do not** apply full NFKC: it rewrites `²`, `½` and others and changes meaning.
- **Test:** unit table for each mapping; a keyword query matches across them.

### F15 (P2, cheap): Long text without spaces makes a giant chunk

`splitLongSentence` splits on whitespace only (CSV-as-txt, minified JSON, leftover data URIs).

- **Fix:** hard-split any unit over `TARGET_TEXT_TOKENS` by characters.
- **Test:** the generated long-line text gives chunks all ≤ target.

### F19 (P2): One rejected chunk fails the whole embedding batch

- **Fix:**
  - On a NIM 422 for a batch, embed that batch one chunk at a time.
  - Leave rejected rows with a NULL alt vector; keyword and the other column still work. Log a count
    only, never content.
  - A 422 is **not retried** and does **not** mark the provider down (it is about the content, not an
    outage). Classify it in `retryPolicy.ts`.
- **Test:** a batch with one rejected item → other vectors stored, the rejected one NULL, no retry,
  breaker not tripped.

## Definition of done

1. Every item's tests above, plus a fixture generator for each new fixture.
2. `cd api && npm run typecheck && npm test`; `cd web && npm run typecheck`: green.
3. **Real stack.**
   - Rebuild with `env -u GEMINI_API_KEY docker compose up -d --build api web`. A stale Windows
     `GEMINI_API_KEY` overrides `.env` otherwise.
   - Use your own test user only. Upload the audit repros or your generated equivalents and show:
     - `docx-image.docx` READY, with the image content answerable;
     - `pdf-invoice.pdf`: "What is the total amount due?" answered with a citation;
     - `pdf-form.pdf`: a field value answered;
     - a library-wide chat with one small doc answering "what is this document about?";
     - `pdf-12scanned.pdf` showing the skipped-pages notice (a UI screenshot if you can render the
       web app, otherwise the DTO field).
4. **Full eval:** no regression from the TECH-05 results (23/23, 6/6 including Q23, 3/3 follow-ups,
   F1 3/3, F4 11/11). Record results in TECH-01 §8 and `eval/results.md`. F2 will change chunk
   boundaries, so compare carefully and report any changed metric with its cause.
5. One commit per item group (F2; F1; F3; F4; F6+F7; F12; F14+F15+F19; docs/eval), so each is
   reviewable on its own.
