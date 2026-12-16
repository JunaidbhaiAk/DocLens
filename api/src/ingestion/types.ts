export interface ParsedPage {
  page: number | null;
  markdown: string;
}

export interface ParseStats {
  totalPages: number | null;
  visionPages: number[];
  fallbackPages: number[];
  visionDurationMs?: number;
  /** How many vision pages each provider read (the NIM fallback reads them while Gemini is down). */
  visionProviders?: { gemini: number; openai: number };
}

export interface ParsedDocument {
  pageCount: number | null;
  pages: ParsedPage[];
  parseStats: ParseStats;
}

export class IngestionError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "IngestionError";
    this.code = code;
  }
}
