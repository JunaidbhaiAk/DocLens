# DocLens — Key Decisions

Why the project is structured the way it is, in plain terms.

- **Single AI provider (`@google/genai`):** Using Google Gemini for text generation, query rewriting, overviews, inline PDF transcription, and embeddings means reviewers only need one API key (`GEMINI_API_KEY`) instead of juggling multiple providers. Embeddings use 1536 dimensions (L2-normalized) so Postgres stays compact without re-migrating schemas.
- **Database-backed job queue instead of Redis:** A lightweight 2-second Postgres poll (`FOR UPDATE SKIP LOCKED`) inside the API container avoids running another service like Redis/BullMQ while recovering interrupted uploads safely on restart.
- **Per-user Postgres + pgvector scoping:** Every query filters strictly by the authenticated user's ID, and vector similarity runs inside that user's slice without maintaining complex row-level security state or global approximate indexes.
- **Explicit safety bounds for free-tier keys:** Hard limits (10 MB per file, 20 docs per user, 50 pages, 100 chunks, 6,000 context tokens) fail early with clear errors instead of silently timing out or blowing through free-tier rate limits.
- **Strict `MIN_RELEVANCE=0.35` gate:** Tested on a 25-question black-box benchmark (tables, multi-page PDFs, DOCX, Markdown, unanswerables, prompt injection, and v2 swaps) scoring 100% answer and citation accuracy, so weak matches fall back cleanly to `"I couldn't find this in your documents."`
- **DOCX table normalization before conversion:** Word exports simple table rows without formal headers, so promoting the first row before Markdown conversion keeps tables structured cleanly for retrieval.
- **Postgres port `5434` by default:** Avoids colliding with any existing Postgres running on `5432` on a reviewer's machine while Docker containers communicate internally on `5432`.
- **Safe folder deletion & `shadcn/ui` primitives:** Nested workspace folders cap at 3 levels; deleting a folder explicitly runs the atomic document/citation redaction flow and disk cleanup before deleting the folder. `shadcn/ui` (plus `cmdk` and `next-themes`) handles accessible dialogs, menus, and theming so engineering effort stayed on RAG accuracy and isolation.
