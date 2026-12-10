# DocLens — AI Mistakes & Corrections Log

Entries record mistakes caught during tests, reviews, or user feedback.

- **2026-12-10 — Installed `pdfjs-dist@6.5.438` incompatible with `node:20-slim`:** Host runs Node v26 so Vitest passed locally, but `docker compose` (`node:20-slim`) threw `TypeError: Promise.withResolvers is not a function` at runtime when parsing a PDF. Caught by running `pdfjs-dist` directly inside the `api` container. Fixed by pinning `pdfjs-dist@4.10.38` (`engines.node: >=20`).
