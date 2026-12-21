// Generates one-page PDFs with known layouts for the TECH-07 F5 tests (two-column prose, and the
// layouts that must NOT be reordered: invoices, label/value forms, single column, a sidebar).
// Hand-drawn text with pdf-lib; nothing is copied from a real document.
import { PDFDocument, StandardFonts } from "pdf-lib";

type Draw = (text: string, x: number, y: number, size?: number) => void;

async function page(draw: (put: Draw) => void): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([595, 842]);
  draw((text, x, y, size = 10.5) => sheet.drawText(text, { x, y, size, font }));
  return Buffer.from(await doc.save());
}

export const LEFT_COLUMN = [
  "The tenant must give ninety days",
  "written notice before leaving the",
  "property at the end of the fixed",
  "term of the lease. Notice sent by",
  "post is treated as received two",
  "working days after it is posted.",
  "Rent is due on the first day of",
  "each month by bank transfer only.",
];

export const RIGHT_COLUMN = [
  "The landlord keeps the deposit of",
  "1,800 pounds in a government",
  "protected scheme and returns it",
  "within ten days of the tenancy",
  "ending, less any agreed deduction",
  "for damage beyond fair wear and",
  "tear. A written inventory is signed",
  "by both parties on the first day.",
];

export interface TwoColumnOptions {
  title?: string;
  footer?: string;
  /** A full-width heading placed between the fourth and fifth line of each column. */
  middleHeading?: string;
}

/** Prose in two columns (x=50 and x=320), 8 lines each, with optional full-width lines. */
export function twoColumnPdf(options: TwoColumnOptions = {}): Promise<Buffer> {
  return page((put) => {
    if (options.title) put(options.title, 50, 800, 20);
    const draw = (lines: string[], x: number) =>
      lines.forEach((line, i) => {
        const gap = options.middleHeading && i >= 4 ? 34 : 0;
        put(line, x, 760 - i * 15 - gap);
      });
    draw(LEFT_COLUMN, 50);
    draw(RIGHT_COLUMN, 320);
    if (options.middleHeading) put(options.middleHeading, 50, 760 - 4 * 15 + 1, 16);
    if (options.footer) put(options.footer, 50, 40, 9);
  });
}

/** An invoice: long descriptions on the left, short amounts far right. */
export function invoicePdf(): Promise<Buffer> {
  return page((put) => {
    put("INVOICE 20931", 50, 800, 18);
    for (let i = 0; i < 8; i++) {
      put(`Item ${i + 1} ergonomic office chair with arms`, 50, 760 - i * 16);
      put(`GBP ${(i + 1) * 120}.00`, 470, 760 - i * 16);
    }
    put("Total ........ 4,512.80", 50, 600, 12);
  });
}

/** Labels at x=50 and values at x=260, as on a form. */
export function keyValuePdf(): Promise<Buffer> {
  const rows: Array<[string, string]> = [
    ["Name:", "Jane Roe"],
    ["Address:", "12 Quay Street, Leeds LS1 4AB"],
    ["Phone:", "0113 496 0000"],
    ["Email:", "jane@example.com"],
    ["Date of birth:", "03 March 1985"],
    ["Policy number:", "PN-884213-AB"],
    ["Start date:", "1 April 2024"],
    ["Premium:", "GBP 45.20 monthly"],
  ];
  return page((put) =>
    rows.forEach(([label, value], i) => {
      put(label, 50, 780 - i * 18);
      put(value, 260, 780 - i * 18);
    }),
  );
}

/** One column of full-width paragraphs. */
export function singleColumnPdf(): Promise<Buffer> {
  return page((put) => {
    for (let i = 0; i < 20; i++) {
      put(`Line ${i + 1}: the tenant must give ninety days written notice before leaving`, 50, 790 - i * 14);
    }
  });
}

/** A narrow sidebar of short items beside a main column of prose. */
export function sidebarPdf(): Promise<Buffer> {
  return page((put) => {
    ["Skills", "TypeScript", "Node.js", "PostgreSQL", "Docker", "React", "Testing"].forEach((item, i) =>
      put(item, 40, 780 - i * 16),
    );
    for (let i = 0; i < 10; i++) {
      put(`Experience line ${i + 1}: built and shipped features for clients`, 200, 780 - i * 16);
    }
  });
}

/** A form with long labels and long values: eight rows, both columns over 25 characters. */
export function longKeyValuePdf(): Promise<Buffer> {
  return page((put) => {
    for (let i = 0; i < 8; i++) {
      put(`Registered office address of the party ${i + 1}`, 50, 780 - i * 18);
      put(`Unit ${i + 1} Quay Street Business Park, Leeds`, 330, 780 - i * 18);
    }
  });
}
