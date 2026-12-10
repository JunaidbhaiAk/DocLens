# DocLens — UI Enhancement

Make DocLens feel like a polished SaaS product. Keep all privacy, citation, versioning and deletion behavior unchanged.
Allowed new deps: shadcn components (incl. command, dropdown-menu, sheet, tooltip, tabs, skeleton, scroll-area, collapsible, alert-dialog) and next-themes. No other libraries.

## 1. Style

- Geist font, zinc neutrals, one accent color (indigo-600, or indigo-500 in dark mode). Light and dark mode.
- Cards: rounded-xl with a border, no heavy shadows (shadow-sm on hover). Composer: rounded-2xl.
- Transitions 150–200ms ease-out on hover, expand, sidebar, sheets and page fade-in. Off under prefers-reduced-motion.
- No text-link actions like "Edit" or "Del": use icon buttons and ⋯ dropdown menus.
- File-type icon tiles (one `<FileIcon type>` component, lucide icon on a soft background):
  Folder amber · PDF red · DOCX blue · MD violet · TXT slate · Chat indigo.

## 2. Folders (small backend change)

- Prisma: `Folder { id, userId, name, parentId?, createdAt }` (max 3 levels deep), `Document.folderId?`, `Conversation.folderId?`.
- API (scoped by req.userId; another user's resource → 404): `GET /api/workspace/tree` (folders, docs with type and status, chats), folder create/rename/delete, `PATCH /api/documents/:id { folderId }` to move, and `folderId` on upload.
- Deleting a folder deletes its documents through the existing deleteDocument service, after a confirmation that shows the counts.
- A folder chat searches the folder's documents (incl. subfolders) at question time.
- Add tests: folder isolation, and folder delete removes docs and files.

## 3. App Shell

- Collapsible left sidebar (w-64 ↔ icon rail; a Sheet on mobile):
  logo · "+ New" (Upload, New folder, New chat) · search (⌘K) · Home, Documents, Chats, Settings ·
  **Workspace tree**: Folder → Documents → Chats under each document. Rows have a chevron, FileIcon, truncated title, and a ⋯ menu on hover (Rename, Move, New chat, Delete). The active row is highlighted, and processing docs show a small spinner.
  Footer: user menu (avatar initials, email, theme toggle, Log out).
- Each page header: breadcrumbs on the left, actions on the right.

## 4. Pages

- **Home:** greeting, upload drop zone, recent documents (cards), recent chats, 3 suggested questions.
- **Folder:** header with "Ask about this folder", a grid of subfolders and documents, drag-and-drop upload into the folder.
- **Document:** header (large FileIcon, title, version badge, status, "Chat with this document", ⋯ menu). Tabs:
  Overview (summary, topic chips, **3 suggested question cards** that start a chat when clicked) · Chats · Versions · Preview.
- **Settings:** account, theme, delete account (danger zone).

## 5. Chat (should feel like a modern AI assistant)

- Centered thread (max-w-3xl). User messages are right-aligned bubbles. Assistant messages are left-aligned with a small avatar, no bubble, nicely styled Markdown and tables.
- Before tokens arrive, show a status line: "Searching your documents…" → "Writing…". The backend sends an SSE `status` event for this. Then stream the text with a blinking caret. Auto-scroll only when the user is already at the bottom.
- Citation chips [n]: hover shows "doc · vN · p.X". Click opens a right **Sheet** with the quote and "Open at page X". Remove the always-visible empty source panel.
- Under each answer: "From N passages" and a Copy button. A not-found answer is a soft amber card with tips. An error is a red card with Retry.
- Composer: autosizing textarea, accent-colored send button, a **Stop** button while streaming (aborts the request; the server stops and doesn't save a partial answer). Enter sends, Shift+Enter adds a new line.
- Header: breadcrumbs plus a scope pill (All documents / folder / document).
- Empty chat: "What would you like to know?" and 3 suggested questions.

## 6. Feedback & Polish

- Toasts (sonner) for upload started, ready (with an Open action), failed (with the reason), new version live, moved, deleted. Trigger them from the existing polling.
- ⌘K command palette: search documents, folders and chats; actions Upload, New folder, New chat.
- Skeleton loaders instead of spinners. Every empty state has an icon, one line of text, and an action.
- Delete dialogs state exactly what will be removed.
- Accessible: keyboard navigation, focus rings, aria-labels on icon buttons, AA contrast. Responsive at 1440, 1024 and 390px.

## 7. Done When

- Typecheck and tests pass, and `docker compose up --build` works.
- This flow works: create folder "National Geographic" → upload 2 PDFs into it → "ready" toasts → open a document → click a suggested question → streamed answer with citations → open the source sheet → folder chat → delete a document.
- Commit with human-readable messages (RULES §9), open the PR, and stop.
