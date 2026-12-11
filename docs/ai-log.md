# DocLens — AI Mistakes & Corrections Log

Places where the AI got something wrong during development, how it was caught, and the fix.

- **2026-12-10 — PDF parser broke inside Docker (Node version mismatch):** The AI installed a newer PDF parser (`pdfjs-dist`) that worked on Node 26 locally, so unit tests passed. When we tested inside the Docker container (Node 20), PDF uploads crashed at runtime with a missing `Promise.withResolvers` error. Caught by testing real uploads in Docker; fixed by pinning `pdfjs-dist` to v4.10.38, which supports Node 20.
- **2026-12-10 — Test mock leaked into the next test:** In the edge-case suite, an early retrieval threshold returned before calling the AI mock, leaving an unused mocked answer queued that ran during the following test instead. Caught when the next test returned the wrong mocked text; fixed by resetting mocks before each test and making sure the queued mock actually runs in its own test.
- **2026-12-10 — Word (.docx) tables dropped Markdown formatting:** The HTML-to-Markdown converter needed formal table headers (`<thead>`/`<th>`) to produce Markdown pipe tables, whereas Word documents exported simple rows without them—causing tables to fall back to raw HTML. Caught while checking the sample vendor SLA `.docx` file; fixed by promoting the first table row to a header before conversion and adding a test for it.
