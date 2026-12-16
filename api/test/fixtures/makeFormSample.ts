// Regenerates form-filled.pdf and form-blank.pdf (TECH-06 F3): the same one-page form with labels,
// text fields, a dropdown and two checkboxes. In the filled copy the values live only in the
// widget annotations, not in the page's text layer. All names and numbers are made up.
// Run from api/: npx tsx test/fixtures/makeFormSample.ts
import { writeFile } from "node:fs/promises";
import { PDFDocument, StandardFonts } from "pdf-lib";

async function build(filled: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const form = doc.getForm();
  page.drawText("Tenancy application", { x: 50, y: 800, size: 11, font });

  const textFields: Array<[string, string, string]> = [
    ["Applicant full name:", "name", "Priya Shah"],
    ["Monthly income (GBP):", "income", "4,250"],
    ["Current address:", "addr", "12 Quay Street, Leeds LS1 4AB"],
  ];
  textFields.forEach(([label, id, value], i) => {
    const y = 760 - i * 40;
    page.drawText(label, { x: 50, y, size: 11, font });
    const field = form.createTextField(id);
    if (filled) field.setText(value);
    field.addToPage(page, { x: 220, y: y - 6, width: 250, height: 20, font });
  });

  page.drawText("Preferred lease term:", { x: 50, y: 640, size: 11, font });
  const term = form.createDropdown("term");
  term.addOptions(["6 months", "12 months", "24 months"]);
  if (filled) term.select("12 months");
  term.addToPage(page, { x: 220, y: 634, width: 150, height: 20, font });

  page.drawText("Has pets", { x: 70, y: 600, size: 11, font });
  const pets = form.createCheckBox("pets");
  pets.addToPage(page, { x: 50, y: 596, width: 14, height: 14 });
  // After addToPage: check() sets the state on existing widgets only.
  if (filled) pets.check();
  page.drawText("Smoker", { x: 70, y: 575, size: 11, font });
  const smoker = form.createCheckBox("smoker");
  smoker.addToPage(page, { x: 50, y: 571, width: 14, height: 14 });

  form.updateFieldAppearances(font);
  return doc.save();
}

for (const [name, filled] of [["form-filled.pdf", true], ["form-blank.pdf", false]] as const) {
  const bytes = await build(filled);
  await writeFile(new URL(`./${name}`, import.meta.url), bytes);
  console.log(`${name}: ${bytes.length} bytes`);
}
