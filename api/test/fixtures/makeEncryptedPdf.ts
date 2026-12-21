// Generates a minimal owner-password PDF (standard security handler, RC4 40-bit, revision 2) for
// TECH-07 F8: print and copy are restricted but the user password is empty, so pdfjs opens it
// without a password while pdf-lib's page copy carries streams it cannot decrypt (a blank page).
// Hand-written PDF objects; nothing is copied from a real document.
import { createHash } from "node:crypto";

const PAD = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");

const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();

function rc4(key: Buffer, data: Buffer): Buffer {
  const state = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + (state[i] ?? 0) + (key[i % key.length] ?? 0)) & 255;
    [state[i], state[j]] = [state[j] ?? 0, state[i] ?? 0];
  }
  const out = Buffer.alloc(data.length);
  let a = 0;
  let b = 0;
  for (let k = 0; k < data.length; k++) {
    a = (a + 1) & 255;
    b = (b + (state[a] ?? 0)) & 255;
    [state[a], state[b]] = [state[b] ?? 0, state[a] ?? 0];
    out[k] = (data[k] ?? 0) ^ (state[((state[a] ?? 0) + (state[b] ?? 0)) & 255] ?? 0);
  }
  return out;
}

const padPassword = (password: string) => Buffer.concat([Buffer.from(password, "latin1"), PAD]).subarray(0, 32);

export const ENCRYPTED_PDF_TEXT = "Statement balance on 31 March is 1,234.56 GBP for account 99812.";

export function buildOwnerEncryptedPdf(text = ENCRYPTED_PDF_TEXT): Buffer {
  const id = Buffer.from("0123456789abcdef0123456789abcdef", "hex");
  const permissions = -44; // no print, no copy
  const permissionBytes = Buffer.alloc(4);
  permissionBytes.writeInt32LE(permissions);
  const ownerEntry = rc4(md5(padPassword("owner-secret")).subarray(0, 5), padPassword(""));
  const key = md5(padPassword(""), ownerEntry, permissionBytes, id).subarray(0, 5);
  const userEntry = rc4(key, PAD);
  const objectKey = (n: number) =>
    md5(key, Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0, 0])).subarray(0, 10);

  const encryptedContent = rc4(objectKey(4), Buffer.from(`BT /F1 14 Tf 72 720 Td (${text}) Tj ET`));
  const objects: Buffer[] = [];
  objects[1] = Buffer.from("<< /Type /Catalog /Pages 2 0 R >>");
  objects[2] = Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  objects[3] = Buffer.from(
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
  );
  objects[4] = Buffer.concat([
    Buffer.from(`<< /Length ${encryptedContent.length} >>\nstream\n`, "latin1"),
    encryptedContent,
    Buffer.from("\nendstream"),
  ]);
  objects[5] = Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  objects[6] = Buffer.from(
    `<< /Filter /Standard /V 1 /R 2 /O <${ownerEntry.toString("hex")}> /U <${userEntry.toString("hex")}> /P ${permissions} >>`,
  );

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let length = parts[0]?.length ?? 0;
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = length;
    const chunk = Buffer.concat([Buffer.from(`${n} 0 obj\n`), objects[n] ?? Buffer.alloc(0), Buffer.from("\nendobj\n")]);
    parts.push(chunk);
    length += chunk.length;
  }
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++) {
    xref += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  }
  parts.push(
    Buffer.from(
      `${xref}trailer\n<< /Size ${objects.length} /Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString("hex")}> <${id.toString("hex")}>] >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}
