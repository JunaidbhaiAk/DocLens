import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { fileTypeFromFile } from "file-type";
import { AppError } from "../lib/errors.js";

const PDF_MIME = "application/pdf";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const TEXT_MIME_BY_EXT: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
};

export interface ValidatedUpload {
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export function deriveDocumentTitle(originalName: string): string {
  const base = basename(originalName);
  const ext = extname(base);
  const stripped = (ext ? base.slice(0, -ext.length) : base).trim();
  if (stripped.length === 0) {
    return "Untitled document";
  }
  return stripped.slice(0, 200);
}

export async function validateUploadedFile(
  tempPath: string,
  originalName: string,
): Promise<ValidatedUpload> {
  const fileStat = await stat(tempPath);
  if (fileStat.size === 0) {
    throw new AppError(400, "EMPTY_FILE", "The uploaded file is empty.");
  }

  const detected = await fileTypeFromFile(tempPath);
  const ext = extname(originalName).toLowerCase();
  const contents = await readFile(tempPath);

  let mimeType: string | undefined;
  if (detected?.mime === PDF_MIME || detected?.mime === DOCX_MIME) {
    mimeType = detected.mime;
  } else if (!detected && TEXT_MIME_BY_EXT[ext]) {
    if (contents.includes(0)) {
      throw new AppError(
        400,
        "UNSUPPORTED_TYPE",
        "Unsupported file type. Upload a PDF, DOCX, TXT, or MD file.",
      );
    }
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(contents);
      mimeType = TEXT_MIME_BY_EXT[ext];
    } catch {
      throw new AppError(400, "UNSUPPORTED_TYPE", "Text and Markdown files must be valid UTF-8.");
    }
  }

  if (!mimeType) {
    throw new AppError(
      400,
      "UNSUPPORTED_TYPE",
      "Unsupported file type. Upload a PDF, DOCX, TXT, or MD file.",
    );
  }

  const sha256 = createHash("sha256").update(contents).digest("hex");
  return { mimeType, sizeBytes: fileStat.size, sha256 };
}
