function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function stripMarkdownForSearch(supportingText: string): string[] {
  const lines = supportingText.split(/\r?\n/);
  const phrases: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Skip GFM table separator rows like | --- | --- |
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) continue;

    if (trimmed.includes("|")) {
      // Table row: collect meaningful multi-char cells and combined row tokens
      const cells = trimmed
        .split("|")
        .map((c) => normalizeForMatch(c.replace(/[*_`]/g, "")))
        .filter((c) => c.length >= 2);
      const joined = cells.join(" ");
      if (joined.length >= 8) {
        phrases.push(joined);
      }
      for (const cell of cells) {
        if (cell.split(" ").length >= 2 || cell.length >= 10) {
          phrases.push(cell);
        }
      }
    } else {
      const clean = normalizeForMatch(trimmed.replace(/^#{1,6}\s+/, "").replace(/[*_`]/g, ""));
      if (clean.length >= 8) {
        phrases.push(clean);
      }
    }
  }

  return Array.from(new Set(phrases)).sort((a, b) => b.length - a.length);
}

export function buildPhraseWindows(phrase: string): string[] {
  const words = phrase.split(" ").filter(Boolean);
  const windows: string[] = [phrase];
  // Add sliding 6-word and 4-word windows to survive line-wrapping or partial cell layout differences
  for (const winSize of [6, 4]) {
    if (words.length > winSize) {
      for (let i = 0; i <= words.length - winSize; i++) {
        windows.push(words.slice(i, i + winSize).join(" "));
      }
    }
  }
  return windows;
}

export function pageTextMatchesSupporting(pageRawText: string, supportingText: string): boolean {
  const normPage = normalizeForMatch(pageRawText);
  if (!normPage) return false;

  const phrases = stripMarkdownForSearch(supportingText);
  for (const phrase of phrases) {
    for (const win of buildPhraseWindows(phrase)) {
      if (win.length >= 10 && normPage.includes(win)) {
        return true;
      }
    }
  }
  return false;
}

export function clearTextLayerHighlights(container: HTMLElement): void {
  const prev = container.querySelectorAll(".doclens-pdf-highlight");
  for (const el of prev) {
    el.classList.remove("doclens-pdf-highlight");
  }
}

export function applyTextLayerHighlight(
  container: HTMLElement,
  supportingText: string,
  options: { scroll?: boolean } = {},
): boolean {
  clearTextLayerHighlights(container);

  const textLayer = container.querySelector(".react-pdf__Page__textContent");
  if (!textLayer) return false;

  const spans = Array.from(textLayer.querySelectorAll("span"));
  if (spans.length === 0) return false;

  // Build normalized string mapping every character index to its span index (plain textContent only)
  const charToSpan: number[] = [];
  let normalizedText = "";

  spans.forEach((span, spanIdx) => {
    const raw = (span.textContent ?? "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!raw) return;
    if (normalizedText.length > 0) {
      normalizedText += " ";
      charToSpan.push(spanIdx);
    }
    for (let i = 0; i < raw.length; i++) {
      normalizedText += raw[i];
      charToSpan.push(spanIdx);
    }
  });

  if (!normalizedText) return false;

  const phrases = stripMarkdownForSearch(supportingText);
  const matchedSpanIndices = new Set<number>();

  for (const phrase of phrases) {
    const windows = buildPhraseWindows(phrase);
    let matchedPhrase = false;
    for (const win of windows) {
      if (win.length < 10) continue;
      const idx = normalizedText.indexOf(win);
      if (idx !== -1) {
        for (let k = idx; k < idx + win.length; k++) {
          const sIdx = charToSpan[k];
          if (sIdx !== undefined) {
            matchedSpanIndices.add(sIdx);
          }
        }
        matchedPhrase = true;
        break;
      }
    }
    if (matchedPhrase && phrases.length === 1) break;
  }

  if (matchedSpanIndices.size === 0) {
    return false;
  }

  const ordered = Array.from(matchedSpanIndices).sort((a, b) => a - b);
  let firstSpan: HTMLElement | null = null;
  for (const idx of ordered) {
    const span = spans[idx];
    if (span) {
      span.classList.add("doclens-pdf-highlight");
      if (!firstSpan) firstSpan = span;
    }
  }

  if (options.scroll !== false) {
    firstSpan?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  return firstSpan !== null;
}
