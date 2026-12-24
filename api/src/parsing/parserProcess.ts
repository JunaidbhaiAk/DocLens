import { fork, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { IngestionError } from "../ingestion/types.js";
import { AppError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { ANSWER_SCHEMA, RESULT_SCHEMAS, type ParserRequest, type ParserResults } from "./requests.js";

const MEMORY_LIMIT_MB = 512;
const TIME_LIMIT_MS = 120_000;
const RSS_POLL_MS = 100;

const TOO_SLOW = "This file takes too long to read. Try a smaller or simpler version of it.";
const TOO_BIG = "This file needs too much memory to read. Try a smaller or simpler version of it.";
const UNREADABLE = {
  pdf: "Could not read this PDF file.",
  docx: "Could not read this DOCX file.",
  render: "Could not read this PDF file.",
};

// src/ when running from TypeScript sources, dist/ when built.
const parsingDir = dirname(fileURLToPath(import.meta.url));
const codeDir = dirname(parsingDir);
const fromSources = import.meta.url.endsWith(".ts");
const nodeModulesDir = dirname(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")));

export interface ParserOptions {
  timeoutMs?: number;
  memoryMb?: number;
  /** A test's own child program, to behave badly on purpose. */
  entry?: string;
}

function nodeFlags(op: ParserRequest["op"], memoryMb: number, entry?: string): string[] {
  // Never the repository root: .env lives there.
  const readable = [codeDir, nodeModulesDir, join(dirname(codeDir), "package.json")];
  if (entry) readable.push(dirname(entry));
  return [
    "--permission",
    ...readable.map((path) => `--allow-fs-read=${path}`),
    // Only drawing a page needs the native canvas addon.
    ...(op === "render" ? ["--allow-addons"] : []),
    `--max-old-space-size=${memoryMb}`,
    ...(fromSources ? [`--import=${pathToFileURL(join(parsingDir, "tsResolve.ts")).href}`] : []),
  ];
}

/**
 * Kills a child that runs too long or grows too big. The heap flag does not count buffers, so on
 * Linux the resident size is read too.
 */
function watchLimits(child: ChildProcess, timeoutMs: number, memoryMb: number) {
  const seen = { overTime: false, overMemory: false, peakMb: 0 };
  const timer = setTimeout(() => {
    seen.overTime = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  const poll = async () => {
    // The file is gone once the child has exited.
    const status = await readFile(`/proc/${child.pid}/status`, "utf8").catch(() => "");
    const mb = Math.round(Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024);
    seen.peakMb = Math.max(seen.peakMb, mb);
    if (mb > memoryMb) {
      seen.overMemory = true;
      child.kill("SIGKILL");
    }
  };
  const interval = process.platform === "linux" ? setInterval(() => void poll(), RSS_POLL_MS) : undefined;
  return {
    seen,
    stop: () => {
      clearTimeout(timer);
      clearInterval(interval);
    },
  };
}

interface Ending {
  answer: unknown;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  overTime: boolean;
  overMemory: boolean;
}

/** The child's result, or the error that says why there is none. */
function readEnding<Op extends ParserRequest["op"]>(op: Op, end: Ending): ParserResults[Op] {
  const answer = ANSWER_SCHEMA.safeParse(end.answer);
  if (answer.success) {
    if (!answer.data.ok) {
      throw new IngestionError(answer.data.error.code, answer.data.error.message);
    }
    const result = RESULT_SCHEMAS[op].safeParse(answer.data.result);
    // TypeScript cannot tie the schema picked by `op` to the result type of the same `op`.
    if (result.success) return result.data as ParserResults[Op];
  } else if (end.answer === undefined) {
    if (end.overTime) throw new IngestionError("PARSE_LIMIT_EXCEEDED", TOO_SLOW);
    // 134 and SIGABRT are V8 running out of heap; an unexplained SIGKILL is the system's memory killer.
    const outOfMemory = end.exitCode === 134 || end.signal === "SIGABRT" || end.signal === "SIGKILL";
    if (end.overMemory || outOfMemory) throw new IngestionError("PARSE_LIMIT_EXCEEDED", TOO_BIG);
  }
  throw new IngestionError("PARSE_FAILED", UNREADABLE[op]);
}

function unavailable(): AppError {
  return new AppError(503, "PARSER_UNAVAILABLE", "Files cannot be read right now.");
}

/**
 * Reads one untrusted file in its own locked-down, short-lived Node process: no network, child
 * processes or writes, no secrets in its environment (TECH-09 section 7).
 */
export async function runParser<R extends ParserRequest>(
  request: R,
  signal?: AbortSignal,
  options: ParserOptions = {},
): Promise<ParserResults[R["op"]]> {
  signal?.throwIfAborted();
  const { timeoutMs = TIME_LIMIT_MS, memoryMb = MEMORY_LIMIT_MB, entry } = options;
  const op: R["op"] = request.op;
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    // A synchronous throw from fork lands here too.
    let child: ChildProcess;
    try {
      child = fork(entry ?? join(parsingDir, fromSources ? "child.ts" : "child.js"), [], {
        execArgv: nodeFlags(op, memoryMb, entry),
        env: {},
        cwd: codeDir,
        // Its output may hold document text.
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        signal,
        killSignal: "SIGKILL",
      });
    } catch {
      reject(unavailable());
      return;
    }
    const limits = watchLimits(child, timeoutMs, memoryMb);
    let answer: unknown;
    let reportedPeakMb = 0;
    child.on("message", (message) => {
      answer = message;
      const parsed = ANSWER_SCHEMA.safeParse(message);
      if (parsed.success && parsed.data.ok) reportedPeakMb = parsed.data.peakMb;
      child.kill("SIGKILL");
    });
    child.on("error", () => {
      // With a pid the process exists (an abort, say) and "close" follows.
      if (child.pid !== undefined) return;
      limits.stop();
      reject(unavailable());
    });
    child.on("close", (exitCode, exitSignal) => {
      limits.stop();
      const { overTime, overMemory, peakMb } = limits.seen;
      logger.info(
        { op, exitCode, signal: exitSignal, durationMs: Date.now() - startedAt, peakMb: Math.max(peakMb, reportedPeakMb) },
        "Parser process ended",
      );
      try {
        signal?.throwIfAborted();
        resolve(readEnding(op, { answer, exitCode, signal: exitSignal, overTime, overMemory }));
      } catch (err) {
        reject(err);
      }
    });
    // A child that is already gone is reported by "close"; the callback keeps send from emitting.
    child.send({ ...request, file: request.file.toString("base64") }, () => undefined);
  });
}

// ponytail: one render at a time per process (RULES §11) so parallel vision workers never hold several
// full-size bitmaps at once. Renders take ~250 ms against ~2 s vision calls, so the calls stay parallel.
let renderQueue: Promise<unknown> = Promise.resolve();

/** One PDF page as a base64 PNG, drawn in the parser process. */
export function renderInParser(pdf: Buffer, pageIndex: number, signal?: AbortSignal): Promise<string> {
  const run = renderQueue.then(() => runParser({ op: "render", file: pdf, pageIndex }, signal));
  renderQueue = run.catch(() => undefined);
  return run.then((result) => result.png);
}
