# F3 Find all: live full-size scan (2026-12-22)

One run on the Docker stack with the free-tier models (extraction: `thinkingmachines/inkling-2-mini`, fallback `gemini-3.1-flash-lite`).

**Setup:** 4 generated handbooks, 392 passages (about 127,000 tokens), 20 planted penalty amounts. Question: "List every penalty amount in the handbooks", Find all on, whole library.
The passages were cut by the real chunker but written straight to the database for a throwaway user, without embeddings. A first attempt through normal upload failed (see below).

| Measure | Result |
|---|---|
| Passages read | 368 of 392 (94%) |
| Batches | 33, of which 2 failed |
| Planted amounts found | 19 of 20, each cited; no extra amounts |
| Receipt | "Read 368 of 392 passages (94%). 24 couldn't be read right now. The list may be incomplete." |
| Time | 90.9 s in total; 41 s to reach 368 passages, then about 48 s until the last two batches gave up |

**What went wrong:** near the 30th batch NVIDIA answered 429 (rate limit) and the Gemini fallback did not respond. The last two batches were counted unread, as REQUIREMENTS 7.7 says. The one missed amount was not in the list, and the receipt told the user the list may be incomplete.

**Upload attempt:** the same handbooks (about 32,000 tokens each) could not be uploaded. Gemini embeddings returned 429 and NVIDIA embeddings did not respond; the first document ended as `EMBEDDING_FAILED` after its retries. We did not establish which Gemini limit was hit.
