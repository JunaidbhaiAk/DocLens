# UI-01: Show what the assistant is doing (chat steps)

Status: approved by the product owner, 2026-12-16. Small, separate from the TECH-01 phases.
Audience: the coding agent who builds it, and the reviewer.

## Goal

While an answer is being prepared, show the **real** steps DocLens runs (understand the
follow-up, search, write, check citations) instead of one spinner line. When the answer is done,
collapse the steps into one summary line. This makes the product's promise visible: *DocLens
refuses rather than guesses, and every claim cites a passage.*

Non-goal: showing model "thinking". Thinking is disabled (`thinkingBudget: 0`), and raw model
reasoning is how the Q23 prompt-injection leaked before (`docs/ai-log.md`).

## Decisions (AI Elements review)

Pattern source: shadcn AI Elements (`ui.shadcn.com/docs/ai-elements`). We copy the *pattern*,
not the package.

| Element | Decision | Reason |
|---|---|---|
| Chain of Thought | **Build our own `ChatSteps`** in this pattern | Steps with done / active / pending state and search-result badges map 1:1 to our pipeline |
| Shimmer | **CSS only** on the active step label | The AI Elements one needs `motion`, which is not on the RULES §10 allowlist |
| Task | Not used | Same job as Chain of Thought; one pattern only |
| Suggestion | Not needed | Empty chat already shows overview `suggestedQuestions` |
| Reasoning | **No** | No reasoning tokens; leak risk |
| Sources / InlineCitation | No | `SourcePanel` + `CitationChip` already do more (page jump, highlight) |
| Message / Response / Conversation / PromptInput | No | Duplicates ours; would add `streamdown` / `use-stick-to-bottom` |
| Plan, Queue, Tool, Confirmation, Checkpoint, Branch, Artifact, Canvas/Node/Edge, WebPreview, CodeBlock, Image, ModelSelector, OpenInChat, Context, Loader | No | Agent/coding features we don't have; Loader is replaced by the shimmer |

**Hard rules:** no new dependencies (RULES §10) — do not run the AI Elements installer and do not
add `ai`, `motion`, or `streamdown`. Use existing `collapsible`, `lucide-react`, `tw-animate-css`.

## Flow

While answering (steps appear one by one; the active one shimmers):

```
✓ Understood follow-up as "notice period for tenant"     ← follow-ups only
✓ Found 8 passages in 2 documents   [Tenancy agreement p.4] [Benefits handbook p.2]
● Writing answer…
○ Checking every claim has a source
  …answer streams below…
```

When done, collapsed (click to expand the steps):

```
▸ 8 passages from 2 documents · 4/4 numbers verified     (no numbers: "5 citations checked")
```

Not found:

```
✓ Searched 3 documents
✕ No passage was strong enough, so DocLens isn't guessing
```

## API changes (`api/src/chat/chat.service.ts`, additive only)

Keep the existing `status` event and its `stage` + `text` fields. Add stages and an optional
`detail` object. Old clients ignore unknown stages.

| Order | Stage | When | `detail` |
|---|---|---|---|
| 1 | `understanding` | only when `history.length > 0`, right after `rewriteQuery` returns | `{ query: string }` — the rewritten search query |
| 2 | `searching` | before retrieval (exists today; move it after step 1 for follow-ups) | — |
| 3 | `found` | after `retrieveChunks`, when **not** below threshold | `{ passages: number, documents: [{ id, title }], pages: [{ documentId, title, page }] }` — unique docs; at most 6 page entries, unique by doc+page, `page` may be null |
| 3' | `notFound` | when below threshold, **before** the existing `token` + `final` | `{ documentsSearched: number }` |
| 4 | `writing` | exists today | — |
| 5 | `verifying` | after `streamAnswer` returns, before `validateCitations` | — |

`documentsSearched` = `scope.readyIds.length`, or, when that is empty (whole-library scope means no filter), the count of the user's ready documents. Titles come from `RetrievedChunk.documentTitle`.

**Never** put retrieved passage text, `content`, `sectionPath`, or any model output other than the
rewritten query into a status event. Document text is untrusted (injection), and the steps must not
become a side channel for it. Cap `detail.query` at 200 chars.

The `emptyReply` path (no ready documents) stays as it is: no steps.

Update REQUIREMENTS §7.4 to list the `status` event and its stages.

## Web changes

- `web/src/lib/types.ts`: widen `SseStatusPayload.stage` to the six stages and add an optional
  `detail` (typed union per stage).
- Chat page (`web/src/app/(app)/chat/[id]/page.tsx`): keep an ordered list of received status
  events for the in-flight answer (replace the single `streamStatus` string). Reset it per question.
  Clear it on `final` / `error` / abort exactly where `streamStatus` is cleared today.
- New `web/src/components/chat/ChatSteps.tsx`:
  - Renders steps from the event list. Derived state: every step before the last is done; the last
    is active until `final`. `notFound` renders with an ✕ icon, not a spinner.
  - Pending steps: while `writing` is active, show "Checking every claim has a source" as pending.
  - Document/page badges: small `badge`s with the doc title and `p.N`. Not clickable in v1.
  - Animation: each step enters with `motion-safe:animate-in motion-safe:fade-in
    motion-safe:slide-in-from-left-1`. Active label gets a CSS shimmer (add one `@keyframes` +
    utility class in `globals.css` next to the existing `doclens-sheen`; respect
    `prefers-reduced-motion`).
  - The active step container has `aria-live="polite"`.
- `MessageList.tsx`: replace the spinner line (`streamStatus` block) with `<ChatSteps>`.
- Collapsed summary for finished assistant messages (`AssistantMessage.tsx`):
  `▸ {passages} passages from {docs} documents · {n}/{m} numbers verified` (or `{k} citations
  checked` when the answer has no numbers — markers are checked against sources, which is not the
  same as verifying the claim, so only the numbers check says "verified"), built from data the
  message already has (`citations` for unique docs/passages, `verification` for the counts — read
  `VerificationSummary` in `types.ts`). No DB change, so it also shows after a reload. Expanding it
  shows the cited documents and pages (the live step list is not stored; that's fine). Show nothing
  for `NOT_FOUND` / `ERROR` / `REDACTED` messages and for messages with no citations.
- Match the existing look: `font-sans text-xs text-muted-foreground` for steps, brand colour for the
  done check, existing spacing in `MessageList`. Light and dark themes.

## Tests and checks (definition of done)

1. API test (extend `api/test/chat.test.ts` or a new `api/test/chatSteps.test.ts`, mocks as in the
   existing chat tests):
   - first question: status stages in order `searching → found → writing → verifying`, then `final`;
     `found.detail` has passages/documents/pages and **no** `content` key anywhere in status events.
   - follow-up: `understanding` comes first, with `detail.query`.
   - not found: `searching → notFound`, then the existing token + final.
2. `cd api && npm run typecheck && npm test` — all green.
3. `cd web && npm run typecheck` — green.
4. Visual check: run the stack, ask one question, one follow-up, one unanswerable question.
   Screenshot desktop (1440×900) and phone width (390). Light and dark. Reduced motion: no
   animation.
5. Log any mistake the reviewer catches in `docs/ai-log.md`.

Effort: about a day. No migration, no new dependency.
