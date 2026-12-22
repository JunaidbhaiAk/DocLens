import { describe, expect, it } from "vitest";
import { parseDate } from "../src/dates/parseDate.js";
import { isCountedFromDate, isCountedNotice } from "../src/dates/relativeDate.js";

describe("F5 date parser", () => {
  it.each([
    ["15 March 2027", "2027-03-15"],
    ["March 15th, 2027", "2027-03-15"],
    ["March 15 2027", "2027-03-15"],
    ["15-Mar-2027", "2027-03-15"],
    ["the 1st day of April, 2027", "2027-04-01"],
    ["22nd September 2027", "2027-09-22"],
    ["Sept. 3, 2027", "2027-09-03"],
    ["2027-03-15", "2027-03-15"],
    ["25/04/2027", "2027-04-25"],
    ["25.04.2027", "2027-04-25"],
    ["25-04-2027", "2027-04-25"],
    ["04/25/2027", "2027-04-25"],
    ["05/05/2027", "2027-05-05"],
    ["29 February 2028", "2028-02-29"],
    ["29 February 2000", "2000-02-29"],
    ["15 March 2027 (15/03/2027)", "2027-03-15"],
  ])("reads %s as exactly %s", (text, date) => {
    expect(parseDate(text)).toMatchObject({ kind: "exact", date });
  });

  it.each([
    ["03/04/2027", "ambiguous"],
    ["3.4.2027", "ambiguous"],
    ["15/03/27", "partial"],
    ["15 March 27", "partial"],
    ["March 2027", "partial"],
    ["15 March", "partial"],
    ["the end of April 2027", "partial"],
    ["5th of every month", "none"],
    ["1 April 2027 and each month after", "none"],
    ["annually on 15 March", "none"],
    ["60 days before expiry", "none"],
    ["within thirty days", "none"],
    ["31 February 2027", "impossible"],
    ["29 February 2027", "impossible"],
    ["29 February 2100", "impossible"],
    ["31/04/2027", "impossible"],
    ["2027-13-01", "impossible"],
    ["31/31/2027", "impossible"],
    ["1 April 2026 to 31 March 2027", "ambiguous"],
    ["1-15 March 2027", "ambiguous"],
    ["March or April 2027", "partial"],
    ["60 days before 31 March 2027", "ambiguous"],
  ])("does not give %s an exact date (%s)", (text, kind) => {
    expect(parseDate(text).kind).toBe(kind);
  });

  it("reports where the date starts inside the phrase", () => {
    expect(parseDate("the day of 15 March 2027")).toMatchObject({ kind: "exact", index: 11 });
  });
});

describe("F5 relative date guard", () => {
  it.each([
    "give notice 60 days before ",
    "sixty (60) days prior to the expiry date of ",
    "not less than two months before the expiry date (",
    "within 30 days of ",
    "a period of 12 months from ",
    "within 14 days after the invoice dated ",
    "the business day following ",
    "at least one week in advance of ",
  ])("flags '%s<date>'", (before) => {
    expect(isCountedFromDate(before)).toBe(true);
  });

  it.each([
    "the policy expires on ",
    "payment is due on or before ",
    "the term runs from ",
    "the term of 3 years runs from 1 april 2026 to ",
    "you have 30 days to pay. the lease ends on ",
    "monthly rent stops on or after ",
  ])("accepts '%s<date>'", (before) => {
    expect(isCountedFromDate(before)).toBe(false);
  });

  it("spots a notice period counted back from a date written earlier", () => {
    expect(isCountedNotice("the lease ends on 31 march 2027; tell us 60 days before.")).toBe(true);
    expect(isCountedNotice("it ends on 31 march 2027 unless you give 60 days' notice.")).toBe(true);
    expect(isCountedNotice("notice must reach us by 31 march 2027.")).toBe(false);
  });
});
