import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { mockTranscribePage } = vi.hoisted(() => ({ mockTranscribePage: vi.fn() }));

vi.mock("../src/lib/llm.js", () => ({
  transcribePage: mockTranscribePage,
  isDailyQuotaError: vi.fn(() => false),
}));

// Reaches only extractDocx called here, not the parser process: see the last DOCX test.
const { breakNumbering } = vi.hoisted(() => ({ breakNumbering: { on: false } }));
vi.mock("../src/ingestion/docxNumberDocument.js", () => ({
  applyDocxNumbering: vi.fn(async (zip: { file: (name: string, data: string) => void }) => {
    if (!breakNumbering.on) return false;
    zip.file("word/document.xml", "<w:document><w:body><w:p>broken");
    return true;
  }),
}));

import { parseDocx } from "../src/ingestion/parseDocx.js";
import { parsePdf } from "../src/ingestion/parsePdf.js";
import { extractDocx } from "../src/parsing/extractDocx.js";
import { runParser, type ParserOptions } from "../src/parsing/parserProcess.js";
import { buildDocx } from "./fixtures/docxBuilder.js";

const HOSTILE = fileURLToPath(new URL("./fixtures/hostileParser.ts", import.meta.url));
const SCANNED = fileURLToPath(new URL("./fixtures/scanned-sample.pdf", import.meta.url));

function hostile(command: string, options: ParserOptions = {}, signal?: AbortSignal) {
  const request = { op: "render" as const, file: Buffer.from(command), pageIndex: 0 };
  return runParser(request, signal, { entry: HOSTILE, ...options });
}

async function expectStillWorking(): Promise<void> {
  const { png } = await runParser({ op: "render", file: await readFile(SCANNED), pageIndex: 0 });
  expect(Buffer.from(png, "base64").subarray(1, 4).toString()).toBe("PNG");
}

describe("the parser process has limits", () => {
  it("is killed when it runs too long", async () => {
    await expect(hostile("hang", { timeoutMs: 1500 })).rejects.toMatchObject({
      code: "PARSE_LIMIT_EXCEEDED",
      message: "This file takes too long to read. Try a smaller or simpler version of it.",
    });
    await expectStillWorking();
  });

  const tooBig = {
    code: "PARSE_LIMIT_EXCEEDED",
    message: "This file needs too much memory to read. Try a smaller or simpler version of it.",
  };

  it("fails with the memory message when its heap fills up", async () => {
    await expect(hostile("heap", { memoryMb: 64 })).rejects.toMatchObject(tooBig);
    await expectStillWorking();
  });

  it.runIf(process.platform === "linux")("is killed when buffers outgrow the limit", async () => {
    await expect(hostile("buffers", { memoryMb: 200 })).rejects.toMatchObject(tooBig);
  });

  it("is killed on abort, and the promise rejects with the reason", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("lease lost")), 500);
    await expect(hostile("hang", {}, controller.signal)).rejects.toThrow("lease lost");
    await expect(hostile("hang", {}, controller.signal)).rejects.toThrow("lease lost");
  });

  it("reports a crash as an unreadable file", async () => {
    await expect(hostile("crash")).rejects.toMatchObject({ code: "PARSE_FAILED" });
    await expectStillWorking();
  });
});

describe("the parser process is locked down", () => {
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "doclens-parser-"));
    await writeFile(join(dir, "secret.txt"), "secret");
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("has no network, child processes, writes, outside files or secrets", async () => {
    const { png } = await hostile(`probe\n${join(dir, "secret.txt")}`);
    const report = JSON.parse(png) as Record<"network" | "spawn" | "write" | "read", string> & { env: string[] };

    expect(report).toMatchObject({
      network: "ERR_ACCESS_DENIED",
      spawn: "ERR_ACCESS_DENIED",
      write: "ERR_ACCESS_DENIED",
      read: "ERR_ACCESS_DENIED",
    });
    expect(existsSync(resolve("src", "written-by-parser.txt"))).toBe(false);
    // Windows adds its own system variables to every new process.
    const system =
      /^(HOMEDRIVE|HOMEPATH|LOGONSERVER|PATH|SYSTEMDRIVE|SYSTEMROOT|TEMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i;
    expect(report.env.filter((name) => process.platform !== "win32" || !system.test(name))).toEqual([]);
  });
});

describe("damaged and awkward files", () => {
  it("gives today's messages for a damaged PDF and a damaged DOCX", async () => {
    await expect(parsePdf(Buffer.from("%PDF-1.7 nonsense"))).rejects.toMatchObject({
      code: "PARSE_FAILED",
      message: "Could not read this PDF file.",
    });
    await expect(parseDocx(Buffer.from("PK nonsense"))).rejects.toMatchObject({
      code: "PARSE_FAILED",
      message: "Could not read this DOCX file.",
    });
  });

  it("passes the page limit message on", async () => {
    const file = await readFile(SCANNED);
    const request = { op: "pdf" as const, file, maxPages: 0, imageCoverage: 0.5, maxVisionPages: 1, skipPages: [] };
    await expect(runParser(request)).rejects.toMatchObject({
      code: "TOO_MANY_PAGES",
      message: "This PDF exceeds the 0-page limit.",
    });
  });

  it("reads the scanned page of a PDF pdf-lib cannot load as a PNG", async () => {
    mockTranscribePage.mockResolvedValue({ text: "Read from the picture of the page.", provider: "gemini" });
    // pdfjs forgives a missing header, pdf-lib does not.
    const file = await readFile(SCANNED);
    file.fill(" ", 0, 8);
    await expect(PDFDocument.load(file)).rejects.toThrow();

    const parsed = await parsePdf(file);

    expect(parsed.pages[0]?.markdown).toBe("Read from the picture of the page.");
    const input = mockTranscribePage.mock.calls[0]?.[0] as { pngBase64?: string };
    expect(Buffer.from(input.pngBase64 ?? "", "base64").subarray(1, 4).toString()).toBe("PNG");
  });

  it("keeps mammoth's reading of the original when the numbering rewrite is unreadable", async () => {
    breakNumbering.on = true;
    const parsed = await extractDocx(buildDocx([{ text: "The tenant must give two months notice." }]), 10);
    breakNumbering.on = false;
    expect(parsed.markdown).toContain("two months notice");
  });
});

// Parsing packages must never be loaded by the worker itself (TECH-09 section 7).
describe("the worker's imports", () => {
  const PARSING = /^(pdfjs-dist|pdf-lib|@napi-rs\/canvas|jszip|mammoth|turndown|turndown-plugin-gfm)(\/|$)/;

  /** Everything a module loads at run time: static, re-exported and dynamic imports, not types. */
  function importsOf(path: string, source: string): string[] {
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      let specifier: ts.Node | undefined;
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) specifier = node.moduleSpecifier;
      if (ts.isExportDeclaration(node) && !node.isTypeOnly) specifier = node.moduleSpecifier;
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        specifier = node.arguments[0];
      }
      if (specifier && ts.isStringLiteral(specifier)) found.push(specifier.text);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest));
    return found;
  }

  it("reach no parsing package", async () => {
    const queue = [resolve("src", "worker.ts")];
    const seen = new Set(queue);
    const offenders: string[] = [];
    for (let path = queue.pop(); path; path = queue.pop()) {
      for (const specifier of importsOf(path, await readFile(path, "utf8"))) {
        if (PARSING.test(specifier)) offenders.push(`${path} imports ${specifier}`);
        if (!specifier.startsWith(".")) continue;
        const next = resolve(dirname(path), specifier.replace(/\.js$/, ".ts"));
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }

    expect(offenders).toEqual([]);
    // The walk got as far as the parent side of the parser, and never into the child.
    expect(seen).toContain(resolve("src", "parsing", "parserProcess.ts"));
    expect(seen).not.toContain(resolve("src", "parsing", "child.ts"));
  });
});
