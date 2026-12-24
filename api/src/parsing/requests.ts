import { z } from "zod";

// What the parent and the parser process say to each other. The child imports only the types.

export type ParserRequest =
  | {
      op: "pdf";
      file: Buffer;
      maxPages: number;
      imageCoverage: number;
      maxVisionPages: number;
      /** Pages an earlier attempt already read: no copy of them is needed. */
      skipPages: number[];
    }
  | { op: "docx"; file: Buffer; maxImages: number }
  | { op: "render"; file: Buffer; pageIndex: number };

type OnTheWire<R> = R extends ParserRequest ? Omit<R, "file"> & { file: string } : never;

/** The request as sent over IPC: the file as base64. */
export type WireRequest = OnTheWire<ParserRequest>;

const pageNumber = z.number().int().positive();
const count = z.number().int().nonnegative();

// The child has read an untrusted file, so its answers are checked like any other input.
export const RESULT_SCHEMAS = {
  pdf: z.object({
    totalPages: count,
    pages: z.array(z.object({ page: pageNumber, markdown: z.string() })),
    /** Best first. */
    candidates: z.array(z.object({ page: pageNumber, reason: z.enum(["noText", "table", "image"]) })),
    /** Page number to a 1-page PDF (base64). A page that could not be copied is absent. */
    visionPdfs: z.record(z.string()),
  }),
  docx: z.object({
    markdown: z.string(),
    images: z.array(z.object({ ordinal: pageNumber, pdf: z.string() })),
    skippedImages: count,
  }),
  render: z.object({ png: z.string() }),
};

export type ParserResults = { [Op in keyof typeof RESULT_SCHEMAS]: z.infer<(typeof RESULT_SCHEMAS)[Op]> };

export const ANSWER_SCHEMA = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.unknown(), peakMb: count }),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.enum(["PDF_ENCRYPTED", "TOO_MANY_PAGES", "PARSE_FAILED"]),
      message: z.string().max(200),
    }),
  }),
]);
