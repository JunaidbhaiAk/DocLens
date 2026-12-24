export interface ParsedPage {
  page: number | null;
  markdown: string;
}

export interface ParseStats {
  totalPages: number | null;
  visionPages: number[];
  fallbackPages: number[];
  /** Vision pages chosen because a large image covers them, not because the text layer was weak. */
  imagePages: number[];
  /** Scanned or image pages over MAX_VISION_PAGES: never sent to vision. */
  skippedVisionPages?: number[];
  /** Vision failed on both providers and the page has no text layer: nothing was read. */
  unreadPages?: number[];
  visionDurationMs?: number;
  /** How many vision pages each provider read (the NIM fallback reads them while Gemini is down). */
  visionProviders?: { gemini: number; openai: number };
  /** DOCX only: images not read (logos, unsupported types, over the vision cap). */
  skippedImages?: number;
}

export interface ParsedDocument {
  pageCount: number | null;
  pages: ParsedPage[];
  parseStats: ParseStats;
}

export type VisionReason = "noText" | "table" | "image";

export interface VisionCandidate {
  page: number;
  reason: VisionReason;
}

/** A page with fewer non-space characters than this has no usable text layer. */
export const MIN_TEXT_CHARS = 20;

export function countNonSpace(text: string): number {
  return text.replace(/\s+/g, "").length;
}

export class IngestionError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "IngestionError";
    this.code = code;
  }
}

/** Scanned pages vision has already read, so another attempt does not send them again. */
export interface VisionRead {
  pages: ParsedPage[];
  providers: { gemini: number; openai: number };
}

/** Some pages could not be read for now; carries the ones that were. */
export class VisionRetryError extends IngestionError {
  readonly read: VisionRead;

  constructor(message: string, read: VisionRead) {
    super("VISION_UNAVAILABLE", message);
    this.read = read;
  }
}
