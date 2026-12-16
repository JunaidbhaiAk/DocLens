const LIGATURES: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
};

/**
 * Makes look-alike characters match for keyword search: PDF ligatures, Unicode hyphens and minus,
 * soft hyphens and non-breaking spaces. Run on every document before chunking and on the search
 * query, so `co-pay` written with U+2010 finds `co-pay`, and the ligature in "final" (U+FB01) finds
 * `final`.
 * Deliberately not NFKC: it would also rewrite superscripts, fractions and others, which changes
 * meaning.
 */
export function normalizeText(text: string): string {
  return text
    .replace(/[\uFB00-\uFB04]/g, (ch) => LIGATURES[ch] ?? ch)
    .replace(/[\u2010\u2011\u2012\u2212]/g, "-")
    .replace(/\u00AD/g, "")
    .replace(/[\u00A0\u2007\u202F]/g, " ");
}
