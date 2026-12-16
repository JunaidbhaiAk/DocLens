# TECH-04: Answer small scoped documents from the whole document

Status: approved by the product owner, 2026-12-16. Built on `tech/vision-fallback` (joins PR #27).
Audience: the coding agent who builds it, and the reviewer.

## Problem (found on the owner's real upload)

A scanned one-page letter (`scansmpl.pdf`) was read correctly by NIM vision, and the overview was
right. But in a chat scoped to that document, every question about the document returned NOT_FOUND.
Measured scores against its only chunk (NIM embeddings, `MIN_RELEVANCE_ALT=0.25`):

| Question | Similarity | Result |
|---|---|---|
| What company sent this letter and what was their business focus? | 0.249 | refused (missed by 0.001) |
| what is this doc about? | 0.096 | refused |
| Who is the letter from? | 0.173 | refused |
| What does the letter say about facsimile transmission? | 0.498 | answered |

**Root cause.** Questions *about* a document ("who sent it", "what is it about") share little meaning
with its content, so they score low. Today's gate is
`bestSimilarity < threshold AND keywordCount === 0 → NOT_FOUND`. The keyword leg
(`websearch_to_tsquery`) needs *every* word of the question, so natural sentences match nothing and
the decision rests on similarity alone. In a chat scoped to one small document, refusing on a
similarity number is the wrong gate: the model could read the whole document.

## Decision

1. **Do: small explicit scope → send the whole scope.** If the chat is scoped to specific documents
   or a folder (`scope.readyIds` non-empty) and all their current chunks together fit in
   `SMALL_SCOPE_MAX_TOKENS`, send **all** those chunks as sources and **skip the similarity gate**.
   The not-found guarantee stays with the two gates that already exist:
   - the answer prompt replies exactly with the not-found message when the sources don't answer
     (REQUIREMENTS §7.5);
   - `validateCitations` turns any answer without a valid citation into NOT_FOUND
     (`citations.ts`, `usedIds.length === 0`).
2. **Don't: OR-style keyword matching** (option B from the investigation). With today's gate, any
   keyword hit disables the similarity check. Matching any word would make almost every question
   "hit", which removes the threshold for everyone and breaks "refuses rather than guesses". It
   also would not fix the case above. Record this in `docs/decisions.md`.
3. **Don't lower the threshold** (would weaken refusal everywhere to fix one question type).

## Design

- **`api/src/chat/retrieval.ts`** (RULES: chunk queries only here). New
  `getSmallScopeChunks(userId, readyIds, maxTokens): Promise<RetrievedChunk[] | null>`:
  - Returns null when `readyIds` is empty: library-wide chats are unchanged.
  - Sums `tokenCount` of current-version chunks for those documents (same joins and `userId` filter
    as the existing queries). Over `maxTokens` → null.
  - Otherwise returns every chunk in the `RetrievedChunk` shape, ordered by document then
    `chunkIndex`.
  - Two cheap queries are fine (sum, then fetch). It needs **no embedding**, so it also works when
    every embedding provider is down.
- **`api/src/chat/chat.service.ts`:**
  - After `retrieveChunks`, call `getSmallScopeChunks`. When it returns chunks:
    - Sources = the retrieval-ranked chunks first, then the rest of the scope's chunks (deduped by
      `chunkId`), so the most relevant passages get the lowest marker numbers.
    - Skip `belowThreshold` entirely (no `notFound` status event, no early not-found reply). The
      model and the validator decide.
    - Everything after that is unchanged: the context limit check, streaming, `verifying`, the
      validator, saving.
  - Log `scopeMode: "whole" | "retrieved"` on "Chat answer completed".
  - UI-01 `found` detail reflects the chunks actually sent (passages, documents, pages).
- **Env:** `SMALL_SCOPE_MAX_TOKENS`, default **3000** (half of `MAX_CONTEXT_TOKENS` = 6000, which leaves
  room for history and the question; the existing context-limit check still guards the total).
  Add it to `env.ts`, `.env.example`, `docker-compose.yml`, README.
- **Docs:** REQUIREMENTS §7.x retrieval paragraph (one or two lines), `docs/decisions.md`
  (decisions 1–2).

## Tests (definition of done)

1. Scoped one-chunk document, question with a similarity below the threshold → the answer model **is
   called** with that chunk as a source. Its cited answer is saved as COMPLETE.
2. Same setup, the model replies with the not-found message → NOT_FOUND (the guarantee holds).
3. Same setup, the model answers **without** a valid citation → NOT_FOUND via the validator.
4. Scope over `SMALL_SCOPE_MAX_TOKENS` → old behaviour (threshold gate refuses a low-similarity question).
5. Library-wide chat (no scope) → old behaviour, unchanged.
6. Embedding providers all down + small scope → still answers (no vector needed).
7. `getSmallScopeChunks` respects `userId` (another user's document ids → null or empty, never their
   chunks).
8. `cd api && npm run typecheck && npm test`; `cd web && npm run typecheck`: green.
9. **Real stack** (Gemini still suspended):
   - in conversation `808e8879-9475-4a5d-8310-04666ce32761`, or a new chat scoped to the same
     document, ask the three refused questions: each answered with a citation;
   - one clearly unrelated question in that chat ("What is the annual leave policy?") → NOT_FOUND;
   - **full eval**: no regression from the Phase B results (23/23 answer and citation, 6/6 not-found
     including Q23, 3/3 follow-ups, F4 11/11), and confirm whether eval chats use explicit scope;
   - record results in TECH-01 §8 and `eval/results.md`.
