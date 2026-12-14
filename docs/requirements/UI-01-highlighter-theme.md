# UI-01: Highlighter Theme & Workspace Redesign

**Status:** Ready to build · **Date:** 2026-12-14 · **App:** `web/` only (no API changes)
**Visual reference:** [docs/design/doclens-ui-variants.html](../design/doclens-ui-variants.html). Open it in a
browser. **Variant A1 "Desk"** is the desktop target. **Variant A3 "Focus"** shows the phone behaviour (inline
source preview). A2 is not in scope.
**Supersedes:** `docs/UI_ENHANCEMENT.md` §1 (Style: Geist, zinc, indigo) and its file-icon colours. Everything
else in UI_ENHANCEMENT (folders, shell structure, toasts, ⌘K, etc.) stays.

---

## 0. Read first (rules for the implementing agent)

- Follow `RULES.md`. **No new dependencies.** Fonts come from `next/font/google`, which ships with Next.
- **Behaviour does not change.** Citations, F2 verification, versions, deletion, privacy, streaming, and the API
  stay exactly as they are. This is a visual and layout change only (plus the chat source pane in §6.4).
- All colours come from **tokens** (§2). After this work, no Tailwind palette classes (`indigo-*`, `zinc-*`,
  `amber-*`, `emerald-*`, `red-*`, `blue-*`) and no raw hex or rgba values remain in components. See §8 for the
  exact list.
- Work in the PR order in §10. Run `npm run typecheck` (web) and the api tests before each commit.

## 1. Design intent (why)

DocLens's promise is "answers you can check". The UI should say that at a glance:

- **The highlighter is the brand.** Peach highlight with a red edge marks evidence everywhere: citation chips, the
  highlighted line in the PDF, supporting text.
- **Warm canvas, cool ink.** Warm cream surfaces are easy on the eyes for long reading. Navy text keeps things
  crisp and calm.
- **Red is rare.** Red marks the brand, the selected citation, the focus ring, and one main action per screen.
  Too much red reads as "error".
- **Proof stays in view.** On desktop the source page stays open beside the conversation instead of in pop-ups.

---

## 2. Design tokens

### 2.1 Palette

| Role | Light | Dark | Use |
| ---- | ----- | ---- | --- |
| Canvas (`--background`) | `#FFFAF3` | `#141A24` | Main reading area |
| Panel (`--sidebar`, `--muted`, `--secondary`) | `#FFF2DB` | `#18202B` | Sidebar, right pane, quiet fills |
| Highlight (`--highlight`, `--accent`) | `#FFE5BF` | `rgba(255,229,191,0.16)` | Highlighter, citation chips, hover |
| Brand mark (`--brand`) | `#F62440` | `#FF4D63` | Logo, selected citation edge, focus ring, active nav bar. **Not for small text.** |
| Brand strong (`--brand-strong`) | `#D0142F` | `#E11D3A` | Main action buttons, red text, links |
| Ink (`--foreground`) | `#1E2A3B` | `#F5EEE3` | Body text |
| Muted text (`--muted-foreground`) | `#6A6F7A` | `#A9B0BC` | Secondary text |
| Card / page (`--card`, `--popover`, `--sheet`) | `#FFFFFF` | `#1B2330` | Cards, menus, the PDF/document page |
| Border (`--border`) | `#F0DDC0` | `#2A3442` | Dividers, card edges |
| Input border (`--input`) | `#A8895F` | `#5A6474` | Form field edges (needs 3:1 contrast) |
| Verified (`--verified`) | `#0E7C66` | `#4FD1B0` | "Numbers match", ready status |
| Verified soft (`--verified-soft`) | `#E3F2EE` | `rgba(79,209,176,0.14)` | Verified badge background |
| Warning (`--warn`) | `#A85A00` | `#F5B152` | Flagged numbers, superseded, processing issues |
| Warning soft (`--warn-soft`) | `#FFF0D6` | `rgba(245,177,82,0.14)` | Warning badge/card background |
| Destructive (`--destructive`) | `#B42318` | `#F97066` | Delete, failed |
| Overlay (`--overlay`) | `rgba(30,42,59,0.40)` | `rgba(0,0,0,0.60)` | Dialog and sheet backdrop |

### 2.2 Contrast (checked; keep these pairings)

| Pair | Ratio | Result |
| ---- | ----- | ------ |
| Ink `#1E2A3B` on canvas `#FFFAF3` | ~14:1 | ✅ text |
| Muted `#6A6F7A` on canvas | ~4.9:1 | ✅ text |
| Muted `#6A6F7A` on panel `#FFF2DB` | ~4.5:1 | ✅ text (minimum, don't go lighter) |
| White on brand strong `#D0142F` | ~5.5:1 | ✅ button text |
| Brand strong `#D0142F` on canvas | ~5.3:1 | ✅ red text and links |
| Brand `#F62440` on canvas | ~3.9:1 | ⚠️ **marks and borders only**, never body or small text |
| Verified `#0E7C66` on canvas | ~4.9:1 | ✅ |
| Warning `#A85A00` on canvas | ~5.1:1 | ✅ |
| Input border `#A8895F` on canvas | ~3.2:1 | ✅ UI boundary (WCAG 1.4.11) |

Verify the dark pairs too (target 4.5:1 for text, 3:1 for UI edges), and adjust only the dark values if one fails.

### 2.3 `globals.css`: replace the `:root` and `.dark` blocks

Keep the shadcn token *names* so every primitive picks up the theme automatically. Add the new tokens.

```css
:root {
  --radius: 0.625rem;
  --background: #FFFAF3;
  --foreground: #1E2A3B;
  --card: #FFFFFF;
  --card-foreground: #1E2A3B;
  --popover: #FFFFFF;
  --popover-foreground: #1E2A3B;
  --primary: #1E2A3B;            /* default buttons are navy, not red */
  --primary-foreground: #FFFAF3;
  --secondary: #FFF2DB;
  --secondary-foreground: #1E2A3B;
  --muted: #FFF2DB;
  --muted-foreground: #6A6F7A;
  --accent: #FFE5BF;
  --accent-foreground: #1E2A3B;
  --destructive: #B42318;
  --border: #F0DDC0;
  --input: #A8895F;
  --ring: #F62440;
  --chart-1: #D0142F;
  --chart-2: #0E7C66;
  --chart-3: #A85A00;
  --chart-4: #3B5B8C;
  --chart-5: #6A6F7A;
  --sidebar: #FFF2DB;
  --sidebar-foreground: #1E2A3B;
  --sidebar-primary: #1E2A3B;
  --sidebar-primary-foreground: #FFFAF3;
  --sidebar-accent: #FFE5BF;
  --sidebar-accent-foreground: #1E2A3B;
  --sidebar-border: #F0DDC0;
  --sidebar-ring: #F62440;
  /* DocLens tokens */
  --brand: #F62440;
  --brand-strong: #D0142F;
  --brand-strong-hover: #B80F27;
  --highlight: #FFE5BF;
  --sheet: #FFFFFF;
  --verified: #0E7C66;
  --verified-soft: #E3F2EE;
  --warn: #A85A00;
  --warn-soft: #FFF0D6;
  --overlay: rgba(30, 42, 59, 0.4);
}

.dark {
  --background: #141A24;
  --foreground: #F5EEE3;
  --card: #1B2330;
  --card-foreground: #F5EEE3;
  --popover: #1B2330;
  --popover-foreground: #F5EEE3;
  --primary: #F5EEE3;
  --primary-foreground: #141A24;
  --secondary: #18202B;
  --secondary-foreground: #F5EEE3;
  --muted: #18202B;
  --muted-foreground: #A9B0BC;
  --accent: rgba(255, 229, 191, 0.16);
  --accent-foreground: #F5EEE3;
  --destructive: #F97066;
  --border: #2A3442;
  --input: #5A6474;
  --ring: #FF4D63;
  --chart-1: #FF4D63;
  --chart-2: #4FD1B0;
  --chart-3: #F5B152;
  --chart-4: #7FA3D9;
  --chart-5: #A9B0BC;
  --sidebar: #18202B;
  --sidebar-foreground: #F5EEE3;
  --sidebar-primary: #F5EEE3;
  --sidebar-primary-foreground: #141A24;
  --sidebar-accent: rgba(255, 229, 191, 0.16);
  --sidebar-accent-foreground: #F5EEE3;
  --sidebar-border: #2A3442;
  --sidebar-ring: #FF4D63;
  --brand: #FF4D63;
  --brand-strong: #E11D3A;
  --brand-strong-hover: #C8102E;
  --highlight: rgba(255, 229, 191, 0.16);
  --sheet: #1B2330;
  --verified: #4FD1B0;
  --verified-soft: rgba(79, 209, 176, 0.14);
  --warn: #F5B152;
  --warn-soft: rgba(245, 177, 82, 0.14);
  --overlay: rgba(0, 0, 0, 0.6);
}
```

Add to `@theme inline` so Tailwind classes exist (`bg-brand-strong`, `text-verified`, `bg-highlight`, …):

```css
  --font-sans: var(--font-instrument-sans), ui-sans-serif, system-ui, sans-serif;
  --font-serif: var(--font-literata), Georgia, serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, monospace;
  --color-brand: var(--brand);
  --color-brand-strong: var(--brand-strong);
  --color-brand-strong-hover: var(--brand-strong-hover);
  --color-highlight: var(--highlight);
  --color-sheet: var(--sheet);
  --color-verified: var(--verified);
  --color-verified-soft: var(--verified-soft);
  --color-warn: var(--warn);
  --color-warn-soft: var(--warn-soft);
  --color-overlay: var(--overlay);
```

Also in `globals.css`:

- Replace the `.doclens-pdf-highlight` rules with the token look:
  `background: var(--highlight); box-shadow: inset 3px 0 0 var(--brand); border-radius: 3px;` (one rule, works in
  both themes). In dark mode the highlighted text must stay readable on the PDF page, which is white; if needed,
  use `rgba(255,229,191,0.9)` for the PDF text layer only.
- Add one keyframe, `highlight-swipe` (scaleX 0 → 1 from the left, 400ms ease-out), used only when a citation is
  opened (§6.4). The existing reduced-motion block already disables it.
- Keep `.animate-caret`.

## 3. Typography

| Role | Font | Where |
| ---- | ---- | ----- |
| UI | **Instrument Sans** 400/500/600/700 | Everything by default (`font-sans`) |
| Reading | **Literata** 400/500/600 (optical sizes) | Assistant answer text, source quotes and supporting text, document overview summary, text preview (`font-serif`) |

- `app/layout.tsx`: replace `Geist`/`Geist_Mono` with `Instrument_Sans` (`variable: "--font-instrument-sans"`)
  and `Literata` (`variable: "--font-literata"`, `axes: ["opsz"]`) from `next/font/google`. Drop Geist Mono;
  `font-mono` falls back to the system stack.
- Scale: body 14px (UI), answers 17px / 1.7 line-height (Literata), page titles 18px semibold, section labels
  12.5px semibold muted. **Sentence case everywhere. No all-caps labels.**
- Questions in the thread: 15px semibold sans. Answers: serif. That contrast separates "you asked" from "the
  documents say".

## 4. Usage rules

1. **One red button per screen** (the main action): New question, Send, Upload on empty states, Sign in / Create
   account. Every other button is navy (`default`), `outline`, or `ghost`.
2. **Destructive ≠ brand.** Delete actions use the `destructive` variant and appear only inside confirm dialogs or
   ⋯ menus (red text, never a big red button on a page). Brand red is never used for errors.
3. **Status colours:** ready/verified = `verified`, processing = muted with spinner, warnings/flags/superseded =
   `warn`, failed = `destructive`. Always icon + text, never colour alone.
4. **Highlighter = evidence only.** `bg-highlight` is for citations, supporting text, highlighted PDF lines, and
   hover. Don't use it as decoration.
5. **Selected/active item** (nav row, tab, scope option): `bg-card` + `font-semibold` + a 3px left (or bottom)
   bar in `brand`: `shadow-[inset_3px_0_0_var(--brand)]`.
6. **Focus:** 2px `ring` (brand) with offset. Visible on every interactive element.
7. Radius: 10px default (buttons, inputs, menus), 14px composer and cards, 6px the document page, full for chips.
8. Shadows: none on cards by default. The document page (`sheet`) gets one soft shadow
   (`0 1px 2px rgba(30,42,59,.06), 0 10px 30px rgba(168,90,0,.07)`). Define it once as a utility.

---

## 5. Shared primitives (`components/ui/*`)

| File | Change |
| ---- | ------ |
| `button.tsx` | Add variant **`brand`**: `bg-brand-strong text-white hover:bg-brand-strong-hover`. `link` variant: `text-brand-strong` (remove indigo). `destructive`: keep, now uses the new token. Default size radius → `rounded-[10px]`. |
| `badge.tsx` | Add variants `verified` (`bg-verified-soft text-verified`), `warn` (`bg-warn-soft text-warn`), `brand` (`bg-highlight text-foreground`). |
| `input.tsx`, `textarea.tsx` | Border `border-input`, background `bg-card`, focus `border-brand ring-2 ring-brand/20`. |
| `tabs.tsx` | Active trigger: `bg-card font-semibold` + 2px bottom bar `brand`. List background `bg-muted`. |
| `dialog.tsx`, `sheet.tsx`, `alert-dialog.tsx` | Overlay `bg-black/…` → `bg-overlay`. Content `bg-card`. |
| `dropdown-menu.tsx`, `command.tsx`, `tooltip.tsx` | Item hover/selected `bg-accent`. Tooltip: `bg-foreground text-background`. |
| `skeleton.tsx` | `bg-highlight/60` (warm shimmer, not grey). |
| `sonner.tsx` + `app/layout.tsx` | Remove `richColors`. Style through `toastOptions.classNames`: card background, border, success icon `text-verified`, error `text-destructive`, action button = navy. |
| `scroll-area.tsx`, `separator.tsx`, `card.tsx`, `collapsible.tsx`, `label.tsx` | Token pass only (they inherit; check for hardcoded values). |
| `FileIcon.tsx` | New colours: pdf `text-brand-strong`, docx `text-chart-4`, md/txt `text-muted-foreground`, folder `text-warn`, chat `text-foreground/70`. Soft tile background `bg-highlight/50`. |
| `EmptyState.tsx` | Icon in a `bg-highlight` circle, one line of text, a `brand` or `outline` action. |
| `ErrorBanner.tsx` | Errors: `bg-destructive/10 text-destructive`. Retry button `outline`. (Today it uses amber; amber now means "check this", not "error".) |
| `ConfirmDialog.tsx` | Confirm button `destructive` for deletes. Body lists exactly what will be removed (unchanged copy). |
| `Spinner.tsx` | `text-muted-foreground`. |

---

## 6. Module-by-module changes

Each module lists its files, what changes, and the hardcoded classes to replace (line numbers as of
`feat/f2-verified-answers`, commit `41635eb`).

### 6.1 App shell: `app/(app)/layout.tsx`, `workspace/Sidebar.tsx`, `workspace/FolderTreeItem.tsx`, `workspace/AppHeader.tsx`

Target (A1):

```
┌──────────────┬───────────────────────────────┬──────────────────┐
│ ▮ DocLens    │ Header: title · scope chip     │ (chat only)      │
│ [Search ⌘K]  │                                 │ Proof pane       │
│ [New question│   page content                  │ §6.4             │
│  (brand)]    │                                 │                  │
│ Documents ⤒  │                                 │                  │
│  ▸ HR policies                                 │                  │
│    Handbook v2                                 │                  │
│ Questions    │                                 │                  │
│ ─────────────│                                 │                  │
│ PS  🔒 Only you can see your files             │                  │
└──────────────┴───────────────────────────────┴──────────────────┘
```

- **Sidebar** (`bg-sidebar`, right border `border-sidebar-border`, width 264px expanded / 52px rail):
  - Logo: a 12×18px skewed bar in `brand` (`skew-x-[-14deg] rounded-sm`) + "DocLens" 17px bold.
  - Search button: full width, `bg-background border`, placeholder "Search or jump to", `<kbd>` hint on the right.
  - Primary action: **New question** (`brand` button, full width). The existing "+ New" menu (Upload / New
    folder / New chat) moves to an upload icon next to the "Documents" section label, plus the ⋯ menus.
  - Sections "Documents" and "Questions": label 12.5px semibold muted, sentence case.
  - Rows: hover `bg-accent`. Active row: rule 4.5 (white card + brand left bar + semibold). Version shown as muted
    "v2" on the right. Processing documents show the small spinner.
  - Footer: avatar (navy circle, initials) + lock icon + "Only you can see your files" (privacy promise, U2). The
    user menu (theme toggle, log out) opens from the avatar.
  - Replace: `Sidebar.tsx` L103, 144, 164, 180, 237, 311, 363, 365 (`bg-zinc-100/200/800` → `bg-accent`),
    L163, 310 (indigo active → rule 4.5), L250 (`border-zinc-300/700` → `border-input`).
  - `FolderTreeItem.tsx` L48, 152 (indigo active → rule 4.5), L49, 153, 161 (zinc → `bg-accent`).
  - Mobile sheet (L426–431): same content, `bg-sidebar`.
- **AppHeader**: height 56px, `bg-background/90 backdrop-blur`, bottom `border`. Breadcrumbs as today. The last
  crumb is semibold ink. Page actions on the right (outline/ghost; at most one brand button).
- **Loading skeleton** (`layout.tsx`): warm skeleton colours come from the primitive.

### 6.2 Command palette & dialogs: `workspace/CommandPalette.tsx`, `workspace/WorkspaceDialogs.tsx`

- Palette: `bg-popover`, input 15px, groups labelled in sentence case, selected item `bg-accent` + brand left bar.
- Dialogs (upload, new folder, rename, move, delete): overlay `bg-overlay`.
  - Upload drop zone: dashed `border-input`, active drag state `border-brand bg-highlight/40`. Replace L313
    (indigo) and L314 (zinc).
  - L368 `text-white`: keep only if it sits on a `brand-strong` or `destructive` background, otherwise use a token.

### 6.3 Auth: `auth/AuthSplitShell.tsx`, `(auth)/login/page.tsx`, `(auth)/signup/page.tsx`

- Left: the form on `bg-background`. Right: product preview on `bg-sidebar`. Replace L48 `bg-zinc-50/950`.
- Redraw the preview mock in the new style: an answer in Literata with a peach citation chip, plus a mini document
  page with one highlighted line (the hero of the brand). Replace L100, 104 (indigo chips → `bg-highlight`),
  L126 (zinc text → `text-muted-foreground`), L176 (indigo → `text-brand-strong`), L187 (zinc → `bg-accent`).
- L115 error text: `text-destructive`.
- Submit buttons ("Sign in", "Create account") use the `brand` variant. Inputs per §5.
- Headline copy stays. Add the small privacy line under the form: "Your documents stay private to your account."

### 6.4 Chat conversation: `(app)/chat/[id]/page.tsx`, `chat/MessageList.tsx`, `chat/AssistantMessage.tsx`, `chat/CitationChip.tsx`, `chat/SourcePanel.tsx`, `chat/ChatInput.tsx`, `chat/ScopeSelector.tsx`, `components/PdfViewer.tsx`

**This is the main layout change: the proof stays in view.**

| Screen width | Source behaviour |
| ------------ | ---------------- |
| **≥ 1280px** | A **persistent right pane** (400–460px, `bg-sidebar`, left border) replaces the Sheet *and* the PDF dialog. It holds: the "Sources in this chat" chips → document name + "Page 2, version 2" → status line (F2 copy, e.g. "Highlighted on page 2") → the **PDF page rendered inline** (`PdfViewer`, width fitted to the pane) with the highlight → "Supporting text" block → "Open full document" (opens the existing full dialog). Before any citation is selected, it shows the most recent answer's first citation. With no citations at all, it shows a calm empty state: "Click a citation to see where the answer came from." |
| **768–1279px** | Keep today's right **Sheet** (restyled). "Open at page X" opens the PDF dialog (restyled). |
| **< 768px** | **Inline preview** (A3): clicking a chip expands a card under that answer with the cited line plus one line of context before and after, a "Exact line found" / "Couldn't highlight…" status, and "Open full page" + "Copy quote" buttons. Clicking the same chip again closes it. |

Details:

- **Thread** (`MessageList`): centred, max 660px. User question: 15px semibold sans, no bubble (replace L72 zinc
  bubble). Assistant answer: `font-serif` 17px / 1.7.
- **CitationChip**: default `bg-highlight text-foreground` 12px semibold, radius 4px. Hover `inset 0 -2px 0
  brand`. Selected `bg-brand-strong text-white`. Replace L36–37 (indigo). The tooltip ("doc, vN, p.X") stays.
- **F2 verification** (`AssistantMessage`):
  - Verified badge L301 (emerald) → `text-verified`, plus `bg-verified-soft` when shown as a pill.
  - Flag badge and list L247, 312, 335, 336, 348 (amber) → `warn` / `warn-soft`.
  - Inline flagged-number underline L95 → `decoration-warn` wavy.
  - Copy/footer L327 (zinc) → `bg-accent` hover.
  - L359 (indigo link) → `text-brand-strong`.
  - All copy and behaviour unchanged.
- **Not-found card**: left border 3px `highlight`, serif sentence, tips in muted sans. (Today: amber card. Amber
  now means "check a number", so not-found becomes neutral.)
- **Error card**: `bg-destructive/10`, Retry `outline`.
- **SourcePanel** (Sheet and pane share one component; extract the inner content as `SourceDetail` so both
  layouts render it):
  - The "Supporting text" block: `bg-sheet`, serif 14px, 3px left border `brand` (this is evidence, not a
    warning). Replace L92 amber.
  - "Superseded" label L77 → `text-warn`.
  - "Source deleted" → destructive soft card (unchanged copy).
- **PdfViewer**: page on `bg-sheet` with the sheet shadow. Toolbar uses outline icon buttons. Status line: found =
  `text-verified` + check icon, not found = muted + info icon (F2 copy unchanged). Highlight per §2.3, with the
  `highlight-swipe` animation the first time a highlight appears.
- **ChatInput**: card composer (`bg-card border rounded-[14px]`, soft warm shadow). Focus → `border-brand`
  (replace L49 indigo). Scope chips inside the composer. Send = `brand` icon button. Stop = `outline`.
- **ScopeSelector**: options use rule 4.5 for selected (replace L115–116). Checkbox accent L144
  `accent-zinc-*` → `accent-[var(--brand-strong)]`. Hover L138 → `bg-accent`.
- **Status line while streaming** ("Searching your documents…", "Writing…"): muted sans with the caret.
- **Keyboard (P2, nice to have):** `[` and `]` move to the previous/next citation in the conversation when focus
  isn't in a text field. Show the hint in the header.

### 6.5 Chats list: `(app)/chat/page.tsx`

- List rows: chat icon, title, scope (muted), relative date. Hover `bg-accent`. Replace L151 zinc.
- Empty state: "Ask your first question" + `brand` New question button.

### 6.6 Home: `(app)/home/page.tsx`

- Greeting (18px semibold) + a short line: "Ask a question or add documents."
- Upload drop zone: dashed `border-input`, drag-over `border-brand bg-highlight/40`. Replace L88–89 (indigo).
- Recent documents as rows or small cards (`bg-card border`, FileIcon tile, version, status). Replace L137, 171
  zinc.
- Recent chats list. Links L111, 126 → `text-brand-strong`.
- Suggested questions as `bg-highlight` chips that start a chat.

### 6.7 Documents list: `(app)/documents/page.tsx`, `documents/DocumentTable.tsx`, `documents/StatusBadge.tsx`

- Table on `bg-card`, header row 12.5px semibold muted, row hover `bg-accent` (replace `DocumentTable` L52).
- `StatusBadge`: Queued = muted; Processing = muted + spinner + stage text; Ready = `badge verified`; Failed =
  destructive soft with the reason in the tooltip (replace L32 red). Pending-version text uses `warn` when that
  version failed ("v3 failed, v2 still live").

### 6.8 Document detail: `(app)/documents/[id]/page.tsx`, `documents/DocumentOverview.tsx`, `documents/VersionList.tsx`, `documents/TextPreview.tsx`

- Header: large FileIcon tile, title 20px semibold, version badge, status, **"Ask about this document"**
  (`brand`), ⋯ menu.
- Tabs per §5 (Overview, Chats, Versions, Preview).
- **Overview**: summary in `font-serif` 16px; topic chips `bg-highlight`; suggested questions as `bg-card border`
  cards with a hover brand edge (replace `DocumentOverview` L47 zinc).
- **Versions**: current version row marked with a `verified` "Live" badge; superseded rows `warn` "Superseded";
  failed rows destructive. Delete inside ⋯ only.
- **Preview**: PDF in the restyled `PdfViewer` on `bg-sheet`; DOCX/TXT/MD `TextPreview` in `font-serif` on
  `bg-sheet` with the sheet shadow. Replace L316 zinc.

### 6.9 Folder: `(app)/folders/[id]/page.tsx`

- Header: folder icon (`text-warn`) + name + **"Ask about this folder"** (`brand`).
- Drop zone L200–201 (indigo) → `border-brand bg-highlight/40` on drag-over.
- Grid/list of subfolders and documents: `bg-card border`, hover `bg-accent` (replace L246, 339 zinc).

### 6.10 Settings: `(app)/settings/page.tsx`

- Sections as plain `bg-card border rounded-[14px]` blocks: Account (email), Appearance (Light / Dark / System
  segmented control; selected = rule 4.5), Danger zone (destructive outline border, "Delete account" opens
  ConfirmDialog). Replace L90–91 zinc.

### 6.11 Misc

- `app/page.tsx` (redirect) and `middleware.ts`: no change.
- `lib/*`: no change, except `pdfHighlight.ts`, which must keep using the `doclens-pdf-highlight` class name.
- Favicon/metadata: optional. If added, a red skewed bar on cream (SVG in `app/icon.svg`).

---

## 7. Responsive & motion

- Breakpoints: `≥1280` three columns in chat (sidebar, thread, proof pane). `1024–1279` sidebar + thread (Sheet
  for sources). `768–1023` collapsible rail. `<768` sidebar in a Sheet, inline source preview.
- No horizontal page scroll at 390px. 16px side gutters on phones.
- Motion: one signature animation (the highlighter swipe when a source opens). Existing 120–200ms hover and
  expand transitions are fine. Everything is off under `prefers-reduced-motion` (already handled globally).

## 8. Hardcoded colour removal (complete list)

Replace each occurrence with the token class shown. These are all the palette, hex, and rgba usages outside
`globals.css` today.

| File | Lines | Now | Replace with |
| ---- | ----- | --- | ------------ |
| `workspace/Sidebar.tsx` | 103, 144, 164, 180, 237, 311, 363, 365 | `bg-zinc-100/200`, `dark:bg-zinc-800` | `bg-accent` |
| `workspace/Sidebar.tsx` | 163, 310 | `bg-indigo-50 text-indigo-600 …` | active rule 4.5 |
| `workspace/Sidebar.tsx` | 250 | `border-zinc-300/700` | `border-input` |
| `workspace/FolderTreeItem.tsx` | 48, 152 | indigo active | active rule 4.5 |
| `workspace/FolderTreeItem.tsx` | 49, 153, 161 | zinc hover | `bg-accent` |
| `workspace/WorkspaceDialogs.tsx` | 313, 314 | indigo / zinc drop zone | `border-brand bg-highlight/40` / `border-input bg-muted` |
| `workspace/WorkspaceDialogs.tsx` | 368 | `text-white` | keep only on brand/destructive bg |
| `auth/AuthSplitShell.tsx` | 48 | `bg-zinc-50/950` | `bg-sidebar` |
| `auth/AuthSplitShell.tsx` | 100, 104 | indigo chips | `bg-highlight text-foreground` |
| `auth/AuthSplitShell.tsx` | 115 | `text-red-500/400` | `text-destructive` |
| `auth/AuthSplitShell.tsx` | 126 | `text-zinc-500/400` | `text-muted-foreground` |
| `auth/AuthSplitShell.tsx` | 176 | `text-indigo-600/400` | `text-brand-strong` |
| `auth/AuthSplitShell.tsx` | 187 | `bg-zinc-100/800` | `bg-accent` |
| `chat/CitationChip.tsx` | 36, 37 | indigo | §6.4 chip spec |
| `chat/ChatInput.tsx` | 49 | indigo focus | `focus-within:border-brand focus-within:ring-brand/20` |
| `chat/MessageList.tsx` | 72 | zinc bubble | no bubble, semibold sans |
| `chat/AssistantMessage.tsx` | 95 | `decoration-amber-500` | `decoration-warn` |
| `chat/AssistantMessage.tsx` | 247, 312, 335, 336, 348 | amber | `warn` / `warn-soft` |
| `chat/AssistantMessage.tsx` | 301 | emerald | `verified` / `verified-soft` |
| `chat/AssistantMessage.tsx` | 327 | zinc | `bg-accent` |
| `chat/AssistantMessage.tsx` | 359 | indigo | `text-brand-strong` |
| `chat/SourcePanel.tsx` | 77 | amber | `text-warn` |
| `chat/SourcePanel.tsx` | 92 | amber block | `bg-sheet border-l-[3px] border-brand` |
| `chat/ScopeSelector.tsx` | 115, 116 | indigo / zinc | active rule 4.5 / `bg-accent` |
| `chat/ScopeSelector.tsx` | 138 | zinc | `bg-accent` |
| `chat/ScopeSelector.tsx` | 144 | `accent-zinc-*` | `accent-[var(--brand-strong)]` |
| `app/(app)/chat/page.tsx` | 151 | zinc | `bg-accent` |
| `app/(app)/home/page.tsx` | 88, 89 | indigo drop zone | `border-brand bg-highlight/40` |
| `app/(app)/home/page.tsx` | 111, 126 | indigo links | `text-brand-strong` |
| `app/(app)/home/page.tsx` | 137, 171 | zinc | `bg-accent` |
| `app/(app)/folders/[id]/page.tsx` | 200, 201 | indigo drop zone | `border-brand bg-highlight/40` |
| `app/(app)/folders/[id]/page.tsx` | 246, 339 | zinc | `bg-accent` |
| `app/(app)/documents/[id]/page.tsx` | 316 | zinc | `bg-sheet` / `bg-accent` |
| `app/(app)/settings/page.tsx` | 90, 91 | zinc | `bg-accent` / rule 4.5 |
| `documents/DocumentOverview.tsx` | 47 | zinc | `bg-highlight` chips |
| `documents/DocumentTable.tsx` | 52 | zinc | `bg-accent` |
| `documents/StatusBadge.tsx` | 32 | red | `bg-destructive/10 text-destructive` |
| `ui/FileIcon.tsx` | 11–31 | red/blue/zinc | §5 FileIcon |
| `ui/ErrorBanner.tsx` | 14 | amber | `bg-destructive/10 text-destructive` |
| `ui/button.tsx` | 20 | indigo link | `text-brand-strong` |
| `ui/button.tsx`, `ui/badge.tsx` | 13, 15 | `text-white` on destructive | keep |
| `ui/dialog.tsx`, `ui/sheet.tsx`, `ui/alert-dialog.tsx` | 42, 38, 39 | `bg-black/…` | `bg-overlay` |
| `app/globals.css` | pdf highlight | rgba yellow | §2.3 |

**Check when done.** This must return nothing (run from `web/src`):

```bash
grep -rnE "(indigo|zinc|slate|gray|neutral|stone|amber|emerald|green|red|rose|blue|violet|purple|orange|yellow|sky|teal)-[0-9]{2,3}|bg-black|#[0-9a-fA-F]{3,8}\b|rgba?\(" --include=*.tsx .
```

## 9. Copy changes (small)

| Where | Now | New |
| ----- | --- | --- |
| Sidebar primary action | "+ New" menu | **New question** (upload lives in the Documents section) |
| Sidebar footer | user menu only | adds "Only you can see your files" |
| Proof pane empty | (none) | "Click a citation to see where the answer came from." |
| Document header CTA | "Chat with this document" | **Ask about this document** |
| Folder header CTA | "Ask about this folder" | unchanged |

Everything else (F2 badges, errors, not-found, delete dialogs) keeps its current wording.

## 10. Delivery plan (one PR each, in order)

| PR | Scope | Done when |
| -- | ----- | --------- |
| 1 | Tokens, fonts, `globals.css`, all `components/ui/*` primitives, FileIcon, ErrorBanner, EmptyState | App renders in the new palette in light and dark, nothing broken |
| 2 | Shell: Sidebar, FolderTreeItem, AppHeader, CommandPalette, WorkspaceDialogs, layout skeleton | Navigation matches A1 |
| 3 | Chat: thread, chips, F2 badges, composer, scope, SourceDetail, **≥1280 proof pane**, <768 inline preview, PdfViewer styling | Chat matches A1 (desktop) and A3 (phone) |
| 4 | Home, Documents list, Document detail, Folder, Chats list, Settings, Auth | All pages migrated, §8 grep returns nothing |
| 5 | QA: dark mode pass, contrast spot-checks, 1440 / 1024 / 390 screenshots attached to the PR, keyboard pass | §11 checklist ticked |

Use branch names like `feat/ui-01-tokens`, etc. Follow RULES §9.

## 11. Acceptance checklist

- [ ] §8 grep returns nothing. All colours come from tokens.
- [ ] Light and dark both work. The theme toggle in Settings and the user menu switches instantly.
- [ ] Fonts: Instrument Sans for UI, Literata for answers, quotes, overview summary, and text preview. No Geist left.
- [ ] At most one `brand` button visible per screen.
- [ ] Chat at 1440px: proof pane visible. Clicking a chip updates it with the PDF page, highlight, and supporting
      text, without opening a dialog.
- [ ] Chat at 1024px: Sheet + PDF dialog still work.
- [ ] Chat at 390px: inline preview opens and closes under the answer. No horizontal scroll.
- [ ] F2: verified badge (teal), flagged badge and list (amber), and inline wavy underline render. Behaviour and
      copy are unchanged.
- [ ] Not-found card is neutral (not amber). Error card is destructive soft with Retry.
- [ ] Status badges: Ready (teal), Processing (spinner), Failed (red with reason). Version list states are correct.
- [ ] Every interactive element shows the brand focus ring with the keyboard. Icon buttons have `aria-label`.
- [ ] Contrast pairs in §2.2 hold. Dark pairs verified.
- [ ] Reduced motion: no highlighter swipe, no transitions.
- [ ] `npm run typecheck` (web) clean. API tests green (no API change expected).
- [ ] Screenshots (light/dark × 1440/390) of Home, Chat, Document, Settings, and Login attached to PR 5.
- [ ] `docs/decisions.md`: add one entry ("Highlighter theme: warm canvas, navy ink, red as a rare brand accent;
      replaces zinc/indigo") and note that this brief supersedes UI_ENHANCEMENT §1.
