doclens/
├─ api/ # Express + Prisma + ingestion worker (one process)
│ ├─ prisma/
│ │ ├─ schema.prisma
│ │ └─ migrations/
│ ├─ src/
│ │ ├─ server.ts # starts HTTP server + ingestion worker + cleanup
│ │ ├─ app.ts # express app: middleware, routes, error handler
│ │ ├─ env.ts # zod-validated env (exit on missing)
│ │ ├─ lib/
│ │ │ ├─ prisma.ts # single PrismaClient
│ │ │ ├─ logger.ts # pino with redaction
│ │ │ ├─ errors.ts # AppError, asyncHandler, errorHandler
│ │ │ ├─ storage.ts # save / stream / delete files on disk
│ │ │ ├─ llm.ts # ALL Gemini calls via @google/genai (answer, fast, page transcription)
│ │ │ └─ embeddings.ts # ALL Gemini embedding calls via @google/genai
│ │ ├─ middleware/
│ │ │ ├─ requireAuth.ts # session cookie → req.userId
│ │ │ ├─ originCheck.ts # CSRF: Origin must equal WEB_ORIGIN on mutations
│ │ │ ├─ rateLimits.ts
│ │ │ └─ upload.ts # multer config (disk, size limit, 1 file)
│ │ ├─ auth/
│ │ │ ├─ auth.routes.ts
│ │ │ ├─ auth.service.ts
│ │ │ └─ auth.schemas.ts
│ │ ├─ documents/
│ │ │ ├─ documents.routes.ts
│ │ │ ├─ documents.service.ts # upload, new version, swap, delete + redact
│ │ │ └─ documents.schemas.ts
│ │ ├─ chat/
│ │ │ ├─ chat.routes.ts # conversations CRUD + SSE ask endpoint
│ │ │ ├─ chat.service.ts # answer flow orchestration
│ │ │ ├─ chat.schemas.ts
│ │ │ ├─ retrieval.ts # THE ONLY place chunks are queried for answers
│ │ │ ├─ prompts.ts # ALL prompt text lives here
│ │ │ └─ citations.ts # citation validator
│ │ └─ ingestion/
│ │ ├─ worker.ts # polls & claims QUEUED versions
│ │ ├─ pipeline.ts # parse → chunk → embed → overview → swap
│ │ ├─ parsePdf.ts
│ │ ├─ parseDocx.ts
│ │ ├─ parseText.ts
│ │ ├─ chunker.ts
│ │ ├─ overview.ts # summary, topics, suggested questions
│ │ └─ cleanup.ts # startup recovery + orphan file sweep
│ ├─ test/
│ │ ├─ helpers.ts # db reset, test users, fake LLM/embeddings
│ │ ├─ auth.test.ts
│ │ ├─ isolation.test.ts
│ │ ├─ versioning.test.ts
│ │ ├─ deletion.test.ts
│ │ ├─ upload.test.ts
│ │ ├─ chunker.test.ts
│ │ └─ citations.test.ts
│ ├─ Dockerfile
│ ├─ package.json
│ ├─ tsconfig.json
│ └─ vitest.config.ts
├─ web/ # Next.js (App Router) + Tailwind
│ ├─ src/
│ │ ├─ app/
│ │ │ ├─ layout.tsx
│ │ │ ├─ page.tsx # redirect → /documents
│ │ │ ├─ globals.css
│ │ │ ├─ (auth)/login/page.tsx
│ │ │ ├─ (auth)/signup/page.tsx
│ │ │ └─ (app)/
│ │ │ ├─ layout.tsx # top nav + user menu
│ │ │ ├─ documents/page.tsx
│ │ │ ├─ documents/[id]/page.tsx
│ │ │ ├─ chat/page.tsx
│ │ │ ├─ chat/[id]/page.tsx
│ │ │ └─ settings/page.tsx
│ │ ├─ components/
│ │ │ ├─ ui/ # Button, ConfirmDialog, Spinner, EmptyState, ErrorBanner
│ │ │ ├─ documents/ # UploadDropzone, DocumentTable, StatusBadge, VersionList, DocumentOverview
│ │ │ ├─ chat/ # ConversationList, ScopeSelector, MessageList, AssistantMessage, CitationChip, SourcePanel, ChatInput
│ │ │ └─ PdfViewer.tsx
│ │ ├─ lib/
│ │ │ ├─ api.ts # fetch wrapper; 401 → /login; typed errors
│ │ │ ├─ stream.ts # POST + parse SSE from fetch body
│ │ │ └─ types.ts # DTOs mirroring API responses
│ │ └─ middleware.ts # no `sid` cookie → /login
│ ├─ next.config.ts # rewrite /api/\* → api container
│ ├─ Dockerfile
│ ├─ package.json
│ └─ tsconfig.json
├─ eval/
│ ├─ docs/ # public sample PDFs/DOCX incl. tables, v1/v2 pair, injection doc
│ ├─ questions.json
│ ├─ run-eval.ts # black-box: talks to the API over HTTP
│ └─ results.md
├─ docs/
│ ├─ decisions.md
│ └─ ai-log.md
├─ docker-compose.yml
├─ .env.example
├─ .gitignore
├─ REQUIREMENTS.md
├─ RULES.md
├─ CLAUDE.md
├─ GEMINI.md
└─ README.md
