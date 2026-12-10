import { describe, expect, it } from "vitest";
import {
  NOT_FOUND_MESSAGE,
  validateCitations,
  type CitationSourceInput,
} from "../src/chat/citations.js";

const SAMPLE_SOURCES: CitationSourceInput[] = [
  {
    markerId: 1,
    documentId: "doc-1",
    versionId: "ver-1",
    chunkId: "chunk-1",
    documentTitle: "Handbook",
    versionNumber: 2,
    pageStart: 4,
    pageEnd: 5,
    sectionPath: "Benefits > Leave",
    content: "A".repeat(350),
  },
  {
    markerId: 2,
    documentId: "doc-2",
    versionId: "ver-2",
    chunkId: "chunk-2",
    documentTitle: "Remote Policy",
    versionNumber: 1,
    pageStart: 1,
    pageEnd: 1,
    sectionPath: "Eligibility",
    content: "Employees may work remotely up to 3 days per week.",
  },
];

describe("validateCitations", () => {
  it("strips invalid citation markers while preserving valid ones and truncates quotes to 300 chars", () => {
    const result = validateCitations(
      "Annual leave is 20 days [1][99]. Remote work is allowed [2][0].",
      SAMPLE_SOURCES,
    );

    expect(result.status).toBe("COMPLETE");
    expect(result.content).toBe("Annual leave is 20 days [1]. Remote work is allowed [2].");
    expect(result.markers).toHaveLength(2);
    expect(result.markers[0]).toMatchObject({
      marker: 1,
      documentTitle: "Handbook",
      versionNumber: 2,
      pageStart: 4,
      pageEnd: 5,
    });
    expect(result.markers[0]?.quote.length).toBe(300);
    expect(result.markers[1]?.marker).toBe(2);
  });

  it("replaces answer with NOT_FOUND_MESSAGE when zero valid citations remain", () => {
    const result = validateCitations(
      "The company was founded in 2015 [99] and has 500 employees.",
      SAMPLE_SOURCES,
    );

    expect(result.status).toBe("NOT_FOUND");
    expect(result.content).toBe(NOT_FOUND_MESSAGE);
    expect(result.markers).toEqual([]);
  });

  it("returns NOT_FOUND status when answer is the exact not-found sentence", () => {
    const result = validateCitations(`  ${NOT_FOUND_MESSAGE}  `, SAMPLE_SOURCES);

    expect(result.status).toBe("NOT_FOUND");
    expect(result.content).toBe(NOT_FOUND_MESSAGE);
    expect(result.markers).toEqual([]);
  });
});
