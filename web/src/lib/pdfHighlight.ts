function normalizeForMatch(text: string): string {
  return text
    .replace(/[\u00a0\u2007\u202f]/g, " ")
    .replace(/[\u00ad\u200b\ufeff]/g, "")
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\u2010-\u2012–—−]/g, "-")
    .replace(/ﬁ/g, "fi")
    .replace(/ﬂ/g, "fl")
    .replace(/ﬀ/g, "ff")
    .replace(/ﬃ/g, "ffi")
    .replace(/ﬄ/g, "ffl")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeLoose(text: string): string {
  return normalizeForMatch(text)
    .replace(/(\d),(\d)/g, "$1$2")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripMarkdownFormatting(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*+•]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/[*_`]/g, "");
}

export function stripMarkdownForSearch(supportingText: string): string[] {
  const lines = supportingText.split(/\r?\n/);
  const phrases: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? "").trim();
    if (!trimmed) continue;
    // Skip GFM table separator rows like | --- | --- |
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) continue;

    // Skip GFM table header row if a separator row immediately follows with data rows
    const nextTrimmed = (lines[i + 1] ?? "").trim();
    const isTableHeader =
      trimmed.includes("|") &&
      /^\|?[\s:-]+\|[\s|:-]*$/.test(nextTrimmed) &&
      lines.slice(i + 2).some((l) => l.includes("|") && l.trim().length > 0);
    if (isTableHeader) continue;

    if (trimmed.includes("|")) {
      const cells = trimmed
        .split("|")
        .map((c) => normalizeForMatch(stripMarkdownFormatting(c)))
        .filter((c) => c.length >= 2);
      const joined = cells.join(" ");
      if (joined.length >= 6) {
        phrases.push(joined);
      }
      for (const cell of cells) {
        if (cell.split(" ").length >= 2 || cell.length >= 8) {
          phrases.push(cell);
        }
      }
    } else {
      const clean = normalizeForMatch(stripMarkdownFormatting(trimmed));
      if (clean.length >= 6) {
        phrases.push(clean);
      }
    }
  }

  return Array.from(new Set(phrases)).sort((a, b) => b.length - a.length);
}

export function buildPhraseWindows(phrase: string, minWords = 4): string[] {
  const words = phrase.split(" ").filter(Boolean);
  const windows: string[] = [phrase];
  const sizes = minWords <= 3 ? [6, 4, 3] : [6, 4];
  for (const winSize of sizes) {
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
      if (win.length >= 6 && normPage.includes(win)) {
        return true;
      }
    }
  }

  const loosePage = normalizeLoose(pageRawText);
  if (!loosePage) return false;
  for (const phrase of phrases) {
    const loosePhrase = normalizeLoose(phrase);
    if (!loosePhrase) continue;
    for (const win of buildPhraseWindows(loosePhrase, 3)) {
      if (win.length >= 6 && loosePage.includes(win)) {
        return true;
      }
    }
  }

  return false;
}

export function clearTextLayerHighlights(container: HTMLElement): void {
  const prev = container.querySelectorAll(".doclens-pdf-highlight, .doclens-pdf-highlight-start");
  for (const el of prev) {
    el.classList.remove("doclens-pdf-highlight", "doclens-pdf-highlight-start");
  }
}

function buildIndexedLayerText(
  spans: HTMLElement[],
  normalizer: (s: string) => string,
): { text: string; charToSpan: number[] } {
  const charToSpan: number[] = [];
  let text = "";

  spans.forEach((span, spanIdx) => {
    const piece = normalizer(span.textContent ?? "");
    if (!piece) return;
    if (text.length > 0) {
      text += " ";
      charToSpan.push(spanIdx);
    }
    for (let i = 0; i < piece.length; i++) {
      text += piece[i];
      charToSpan.push(spanIdx);
    }
  });

  return { text, charToSpan };
}

function findMatchedSpanIndices(
  spans: HTMLElement[],
  phrases: string[],
  normalizer: (s: string) => string,
  minWindowChars: number,
  minWords: number,
): Set<number> {
  const { text, charToSpan } = buildIndexedLayerText(spans, normalizer);
  const matched = new Set<number>();
  if (!text) return matched;

  for (const rawPhrase of phrases) {
    const phrase = normalizer(rawPhrase);
    if (!phrase) continue;
    let matchedPhrase = false;
    for (const win of buildPhraseWindows(phrase, minWords)) {
      if (win.length < minWindowChars) continue;
      const idx = text.indexOf(win);
      if (idx !== -1) {
        for (let k = idx; k < idx + win.length; k++) {
          const sIdx = charToSpan[k];
          if (sIdx !== undefined) {
            matched.add(sIdx);
          }
        }
        matchedPhrase = true;
        break;
      }
    }
    if (matchedPhrase && phrases.length === 1) break;
  }

  return matched;
}

export function applyTextLayerHighlight(
  container: HTMLElement,
  supportingText: string,
  options: { scroll?: boolean } = {},
): boolean {
  clearTextLayerHighlights(container);

  const textLayer = container.querySelector(".react-pdf__Page__textContent");
  if (!textLayer) return false;

  // Skip PDF.js .markedContent wrappers (display: contents) and non-leaf spans so highlights
  // attach strictly to positioned visible leaf text runs.
  const spans = Array.from(textLayer.querySelectorAll("span")).filter(
    (el) => !el.classList.contains("markedContent") && el.querySelector("span") === null,
  );
  if (spans.length === 0) return false;

  const phrases = stripMarkdownForSearch(supportingText);
  if (phrases.length === 0) return false;

  let matchedSpanIndices = findMatchedSpanIndices(spans, phrases, normalizeForMatch, 6, 4);
  if (matchedSpanIndices.size === 0) {
    matchedSpanIndices = findMatchedSpanIndices(spans, phrases, normalizeLoose, 6, 3);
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
      if (!firstSpan) {
        firstSpan = span;
        span.classList.add("doclens-pdf-highlight-start");
      }
    }
  }

  if (options.scroll !== false) {
    firstSpan?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  return firstSpan !== null;
}
