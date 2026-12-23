import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parsePdf } from "../src/ingestion/parsePdf.js";
import { annotationItems } from "../src/ingestion/pdfAnnotations.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

describe("TECH-06 F3: filled PDF form fields", () => {
  it("puts each field value on the line of its label", async () => {
    const parsed = await parsePdf(await readFile(fixture("form-filled.pdf")));
    const md = parsed.pages[0]?.markdown ?? "";
    const lines = md.split("\n");

    expect(lines).toContain("Applicant full name: Priya Shah");
    expect(lines).toContain("Monthly income (GBP): 4,250");
    expect(lines).toContain("Current address: 12 Quay Street, Leeds LS1 4AB");
    expect(lines).toContain("Preferred lease term: 12 months");
    // A checked box shows as [x] next to its label; the unchecked one adds nothing.
    expect(md).toMatch(/\[x\] Has pets/);
    expect(md).not.toMatch(/\[x\] Smoker/);
    expect(md).toContain("Smoker");
    expect(parsed.parseStats.visionPages).toEqual([]);
  });

  it("leaves an unfilled form unchanged: labels only", async () => {
    const parsed = await parsePdf(await readFile(fixture("form-blank.pdf")));
    const md = parsed.pages[0]?.markdown ?? "";

    expect(md.split("\n")).toEqual([
      "Tenancy application",
      "Applicant full name:",
      "Monthly income (GBP):",
      "Current address:",
      "Preferred lease term:",
      "Has pets",
      "Smoker",
    ]);
  });

  describe("annotationItems", () => {
    const widget = (over: Record<string, unknown>) => ({
      subtype: "Widget",
      fieldType: "Tx",
      rect: [200, 100, 400, 120],
      ...over,
    });

    it("reads text, choice and free-text annotations and skips empty ones", () => {
      const items = annotationItems(
        [
          widget({ fieldValue: "Alice" }),
          widget({ fieldType: "Ch", fieldValue: ["Red", "Blue"] }),
          widget({ fieldValue: "" }),
          { subtype: "FreeText", contentsObj: { str: "Approved by finance" }, rect: [50, 300, 200, 320] },
          { subtype: "Link", contents: "ignored", rect: [0, 0, 10, 10] },
        ],
        10,
        "",
      );
      expect(items.map((i) => i.str)).toEqual(["Alice", "Red, Blue", "Approved by finance"]);
    });

    it("shows checkboxes and radios as [x] only when on, skips password fields and hidden ones", () => {
      const items = annotationItems(
        [
          widget({ fieldType: "Btn", checkBox: true, fieldValue: "Yes" }),
          widget({ fieldType: "Btn", checkBox: true, fieldValue: "Off" }),
          widget({ fieldType: "Btn", radioButton: true, fieldValue: "A", buttonValue: "A" }),
          widget({ fieldType: "Btn", radioButton: true, fieldValue: "A", buttonValue: "B" }),
          widget({ fieldValue: "s3cret", fieldFlags: 1 << 13 }),
          widget({ fieldValue: "hidden", hidden: true }),
        ],
        10,
        "",
      );
      expect(items.map((i) => i.str)).toEqual(["[x]", "[x]"]);
    });

    it("does not add a value that is already in the text layer (flattened form)", () => {
      const items = annotationItems(
        [widget({ fieldValue: "Priya  Shah" }), widget({ fieldValue: "4,250" })],
        10,
        "Applicant: priya shah",
      );
      expect(items.map((i) => i.str)).toEqual(["4,250"]);
    });

    it("lays multi-line values out line by line from the top of the box", () => {
      const items = annotationItems(
        [widget({ fieldValue: "12 Quay Street\nLeeds", rect: [200, 100, 400, 160] })],
        10,
        "",
      );
      expect(items.map((i) => i.str)).toEqual(["12 Quay Street", "Leeds"]);
      expect((items[0]?.y ?? 0) > (items[1]?.y ?? 0)).toBe(true);
    });
  });
});
