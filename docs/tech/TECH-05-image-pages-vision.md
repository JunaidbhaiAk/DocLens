# TECH-05: Send pages with large images to vision

Status: approved by the product owner, 2026-12-16. Built on `tech/vision-fallback` (joins PR #27).
Audience: the coding agent who builds it, and the reviewer.

## Problem (found on the owner's real upload)

`Microsoft Word - 1.1.3.doc.pdf` is one page: two real text lines ("Sample Scanned Copy: / Academic
Year : 2012-2013") above a large scanned image of a certificate letter. The image holds the actual
content (issuer, date, who is certified). DocLens stored only the 41-character text layer
(`visionPages: []`). Questions about the letter returned not found.

**Root cause.** `classifyPage` (`api/src/ingestion/parsePdf.ts`) decides "needs vision" from the
text layer alone: fewer than 20 non-space characters, or table-like gapped or numeric lines. A page
with a little real text and a big image passes as a text page, so **images are never considered**.

## Design

- **Image coverage per page.** Read the page's drawing operations with pdfjs `page.getOperatorList()`
  and compute the fraction of the page area covered by drawn raster images:
  - **Image ops:** `paintImageXObject`, `paintInlineImageXObject`, `paintImageMaskXObject`,
    `paintImageXObjectRepeat` (each repeat counts), and `paintSolidColorImageMask` is **ignored**
    (it is a fill, not content).
  - **Placement:** an image is drawn into the unit square under the current transformation matrix.
    Track the CTM through `save` / `restore` / `transform`, **and through form XObjects**
    (`paintFormXObjectBegin` applies its matrix, `paintFormXObjectEnd` restores). Many scanners and
    Word exports wrap images in forms, so skipping this gives wrong areas.
  - **Area:** transform the unit square's 4 corners and take the axis-aligned bounding box in user
    space. Clip it to the page view box. Sum the areas, and **cap the coverage at 1.0** (tiled or
    overlapping strips must not exceed the page).
  - Put this in a small pure function (`imageCoverage(fnArray, argsArray, OPS, viewBox)`) with unit
    tests. Keep pdfjs I/O outside it.
- **Rule:** `needsVision = existingTextRule || imageCoverage >= VISION_IMAGE_COVERAGE` (env, default
  **0.25**). Logos, signatures and small diagrams stay below the threshold, so plain text PDFs get no
  extra vision calls.
- **What vision replaces.** For a mixed page, the vision transcription replaces the text-layer
  Markdown for that page (the transcription prompt reads the whole page, both text lines and image).
  If vision fails on both providers, the page keeps its text layer (unchanged behaviour).
- **Stats.** Record in `parseStats` which pages were sent to vision *because of images*
  (`imagePages: number[]`), alongside the existing `visionPages` / `fallbackPages`, so the reason
  is visible.
- **Cost guard.** Unchanged: `MAX_VISION_PAGES` caps vision pages per document. Pick the first N
  candidates in page order as today.
- **Performance.** `getOperatorList()` per page adds parse time. Measure it on the eval PDFs and on a
  50-page text PDF if one is available (or generate one) and report it. If it exceeds about 30 ms per
  page, say so (don't optimise blindly).

## Tests (definition of done)

1. **Unit tests for `imageCoverage`:**
   - one full-page image → about 1.0;
   - a small logo → < 0.05;
   - an image inside a form XObject with a scaling matrix → correct area;
   - `save`/`restore` isolation;
   - overlapping or tiled strips → capped at 1.0;
   - a rotated image → bounding-box area;
   - `paintSolidColorImageMask` ignored.
2. **Committed synthetic fixture** `api/test/fixtures/mixed-text-image.pdf`, built with `pdf-lib`:
   - 2 short text lines plus a large embedded PNG (render a page of an `eval/docs` PDF, as
     `makeScannedSample.ts` does);
   - real text layer, < 300 KB.
   - Do **not** commit the owner's file (it contains a real person's name).
   - **Real parse test (vision mocked):** the page is classified as needing vision and is in
     `imagePages`, and the mocked transcription replaces its Markdown.
3. **Regression:** a normal text PDF with a small logo or no images → no vision. The eval PDFs keep
   the same `visionPages` as before (record before/after per eval PDF).
4. `cd api && npm run typecheck && npm test`; `cd web && npm run typecheck`: green.
5. **Real stack** (`docker compose up -d --build api`):
   - upload `C:\Users\Ishan\Downloads\Microsoft Word - 1.1.3.doc.pdf` under your own test user (not
     the owner's account);
   - it should be READY with page 1 in `visionPages` and `imagePages`;
   - ask in a chat scoped to it: "Who is this certified to?", "What is the date on the letter?",
     "Who signed it?". Each should be answered with a citation;
   - ask "What is the annual leave policy?" → NOT_FOUND.
   - **Full eval:** no regression from the TECH-04 results. Record in TECH-01 §8 and `eval/results.md`.
