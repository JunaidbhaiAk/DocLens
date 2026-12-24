-- When the virus scan found the file clean. Files stored before the scanner existed stay NULL on purpose: they were
-- never scanned, so their preview stays closed until the document is uploaded again. There were none on 2026-12-24.
ALTER TABLE "DocumentVersion" ADD COLUMN "scannedAt" TIMESTAMP(3);
