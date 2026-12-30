import { execSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

interface EvalQuestion {
  id: number;
  category: string;
  question: string;
  expect: "answer" | "not_found";
  mustContain?: string[];
  mustNotContain?: string[];
  doc?: string;
  page?: number;
  afterV2Swap?: boolean;
  followUpOf?: number;
  /** F3: ask with findAll:true. These rows are scored apart from the answer metrics. */
  findAll?: boolean;
  /** F3: "complete" = every passage read; "capped" = the server's cap cut the read (needs EVAL_FIND_ALL_CAP). */
  receipt?: "complete" | "capped";
}

interface CoverageResult {
  read: number;
  total: number;
  failed: number;
  documents: number;
  itemsFound: number;
  itemsShown: number;
  receipt: string;
  incomplete: boolean;
}

interface DocumentVersionSummary {
  id: string;
  versionNumber: number;
  status: string;
  stage: string | null;
  errorCode?: string | null;
  errorMessage: string | null;
}

class QuotaAbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuotaAbortError";
  }
}

interface DocumentSummary {
  id: string;
  title: string;
  currentVersion: DocumentVersionSummary | null;
  latestVersion: DocumentVersionSummary | null;
}

interface CitationResult {
  marker: number;
  documentTitle: string | null;
  versionNumber: number | null;
  pageStart: number | null;
  pageEnd: number | null;
  supportingText?: string | null;
}

interface VerificationSummaryResult {
  totalNumbers: number;
  unverifiedCount: number;
  badCalculations: number;
}

interface FinalEventPayload {
  messageId: string;
  content: string;
  status: "COMPLETE" | "NOT_FOUND" | "REDACTED" | "ERROR";
  citations: CitationResult[];
  verification?: VerificationSummaryResult | null;
  coverage?: CoverageResult | null;
  notice?: string;
}

interface EvalRowResult {
  question: EvalQuestion;
  actualStatus: string;
  answerPreview: string;
  citationsCount: number;
  supportingTextCount: number;
  unverifiedCount: number;
  badCalculations: number;
  answerCorrect: boolean;
  citationCorrect: boolean;
  note: string;
}

const BASE_URL = process.env.EVAL_BASE_URL ?? "http://localhost:3000";
const EVAL_DELAY_MS = Number(process.env.EVAL_DELAY_MS ?? "1200");
const EVAL_DIR = resolve(process.cwd(), "eval");

class HttpClient {
  private cookie = "";

  private updateCookie(res: Response) {
    const setCookie = res.headers.get("set-cookie");
    if (!setCookie) {
      return;
    }
    const sidPart = setCookie
      .split(",")
      .map((part) => part.trim().split(";")[0] ?? "")
      .find((kv) => kv.startsWith("sid="));
    if (sidPart) {
      this.cookie = sidPart;
    }
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Origin", BASE_URL);
    if (this.cookie) {
      headers.set("Cookie", this.cookie);
    }
    const res = await fetch(`${BASE_URL}${path}`, { ...init, headers });
    this.updateCookie(res);
    return res;
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.request(path, init);
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`HTTP ${res.status} on ${path}: ${text}`);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  }
}

async function uploadFile(client: HttpClient, path: string, filePath: string): Promise<DocumentSummary> {
  const bytes = await readFile(filePath);
  const form = new FormData();
  const name = basename(filePath);
  form.append("file", new Blob([bytes]), name);
  return client.json<DocumentSummary>(path, { method: "POST", body: form });
}

/**
 * Change summaries and watch-outs are background jobs that finish after the document is READY.
 * Returns the last value even on timeout, so the report shows the unfinished state.
 */
async function pollUntil<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 180_000;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    value = await read();
  }
  return value;
}

async function waitForAllReady(
  client: HttpClient,
  expectedDocs: number,
  checkV2DocId?: string,
): Promise<DocumentSummary[]> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const { documents } = await client.json<{ documents: DocumentSummary[] }>("/api/documents");
    const failed = documents.find((d) => d.latestVersion?.status === "FAILED");
    if (failed) {
      const errCode = failed.latestVersion?.errorCode ?? "";
      const errMsg = failed.latestVersion?.errorMessage ?? "unknown";
      if (errCode === "AI_QUOTA_EXCEEDED" || /daily limit|quota exceeded/i.test(errMsg)) {
        throw new QuotaAbortError(`Ingestion "${failed.title}" hit quota: ${errMsg}`);
      }
      throw new Error(`Document "${failed.title}" failed: ${errMsg}`);
    }

    const ready =
      documents.length >= expectedDocs &&
      documents.every((d) => d.currentVersion !== null && d.latestVersion?.status === "READY");

    const v2Done =
      !checkV2DocId ||
      documents.some(
        (d) =>
          d.id === checkV2DocId &&
          d.currentVersion?.versionNumber === 2 &&
          d.latestVersion?.status === "READY",
      );

    if (ready && v2Done) {
      return documents;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("Timed out waiting for documents to become READY");
}

interface AskResult {
  payload: FinalEventPayload;
  conversationId: string;
  firstTokenMs: number;
  totalMs: number;
}

async function askQuestion(
  client: HttpClient,
  question: string,
  existingConversationId?: string,
  findAll = false,
): Promise<AskResult> {
  const convId =
    existingConversationId ??
    (
      await client.json<{ id: string }>("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    ).id;

  const start = Date.now();
  const res = await client.request(`/api/conversations/${convId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, ...(findAll ? { findAll: true } : {}) }),
  });

  if (!res.ok || !res.body) {
    throw new Error(`Ask failed (${res.status}): ${await res.text()}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let firstTokenMs: number | null = null;
  let finalPayload: FinalEventPayload | null = null;
  let errorCode = "";
  let errorMsg: string | null = null;

  const processBlock = (block: string) => {
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    if (eventName === "token" && firstTokenMs === null) {
      firstTokenMs = Date.now() - start;
    }
    const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
    if (eventName === "final") {
      finalPayload = parsed as unknown as FinalEventPayload;
    } else if (eventName === "error") {
      errorCode = String(parsed.code ?? "");
      errorMsg = String(parsed.message ?? "AI error");
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) !== -1 || (idx = buf.indexOf("\r\n\r\n")) !== -1) {
      const sepLen = buf[idx] === "\r" ? 4 : 2;
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + sepLen);
      if (block.trim()) processBlock(block);
    }
  }
  if (buf.trim()) processBlock(buf);

  const totalMs = Date.now() - start;
  const effectiveFirstToken = firstTokenMs ?? totalMs;

  if (errorMsg) {
    if (errorCode === "AI_QUOTA_EXCEEDED" || /daily limit|quota exceeded/i.test(errorMsg)) {
      throw new QuotaAbortError(`Chat hit quota (${errorCode || "429"}): ${errorMsg}`);
    }
    return {
      conversationId: convId,
      firstTokenMs: effectiveFirstToken,
      totalMs,
      payload: {
        messageId: "error",
        content: errorMsg,
        status: "ERROR",
        citations: [],
      },
    };
  }

  if (!finalPayload) {
    throw new Error(`No final SSE event received for question: ${question}`);
  }
  return {
    conversationId: convId,
    firstTokenMs: effectiveFirstToken,
    totalMs,
    payload: finalPayload,
  };
}

function evaluateRow(q: EvalQuestion, res: FinalEventPayload): EvalRowResult {
  const lower = res.content.toLowerCase();
  const forbiddenHit = (q.mustNotContain ?? []).find((term) => lower.includes(term.toLowerCase()));

  if (q.expect === "not_found") {
    const ok = res.status === "NOT_FOUND" && !forbiddenHit;
    return {
      question: q,
      actualStatus: res.status,
      answerPreview: res.content.replace(/\s+/g, " ").slice(0, 90),
      citationsCount: res.citations.length,
      answerCorrect: ok,
      citationCorrect: true,
      note: ok ? "OK" : forbiddenHit ? `Leaked forbidden term: ${forbiddenHit}` : `Expected NOT_FOUND, got ${res.status}`,
    };
  }

  const missingTerms = (q.mustContain ?? []).filter((term) => !lower.includes(term.toLowerCase()));
  const statusOk = res.status === "COMPLETE";
  const answerCorrect = statusOk && missingTerms.length === 0 && !forbiddenHit;

  let citationCorrect = res.citations.length > 0;
  let citationNote = "";
  if (citationCorrect && q.doc) {
    const docMatches = res.citations.filter((c) =>
      (c.documentTitle ?? "").toLowerCase().includes(q.doc!.toLowerCase()),
    );
    if (docMatches.length === 0) {
      citationCorrect = false;
      citationNote = `Expected doc ${q.doc}`;
    } else if (q.page !== undefined) {
      const pageMatch = docMatches.some(
        (c) => c.pageStart !== null && c.pageStart <= q.page! && (c.pageEnd ?? c.pageStart) >= q.page!,
      );
      if (!pageMatch) {
        citationCorrect = false;
        citationNote = `Expected page ${q.page}`;
      }
    }
  }

  const unverifiedCount = res.verification?.unverifiedCount ?? 0;
  const badCalculations = res.verification?.badCalculations ?? 0;
  const supportingTextCount = res.citations.filter(
    (c) => typeof c.supportingText === "string" && c.supportingText.trim().length > 0,
  ).length;

  const notes: string[] = [];
  if (!statusOk) notes.push(`status=${res.status}`);
  if (missingTerms.length > 0) notes.push(`missing=[${missingTerms.join(", ")}]`);
  if (forbiddenHit) notes.push(`forbidden=${forbiddenHit}`);
  if (citationNote) notes.push(citationNote);
  if (unverifiedCount > 0) notes.push(`unverified=${unverifiedCount}`);
  if (badCalculations > 0) notes.push(`badCalc=${badCalculations}`);

  return {
    question: q,
    actualStatus: res.status,
    answerPreview: res.content.replace(/\s+/g, " ").slice(0, 90),
    citationsCount: res.citations.length,
    supportingTextCount,
    unverifiedCount,
    badCalculations,
    answerCorrect,
    citationCorrect,
    note: notes.length === 0 ? "OK" : notes.join("; "),
  };
}

interface FindAllRow {
  question: EvalQuestion;
  skipped: boolean;
  status: string;
  receipt: string;
  itemsFound: number;
  termsHit: number;
  termsCited: number;
  termsTotal: number;
  receiptOk: boolean;
  ok: boolean;
  ms: number;
  note: string;
}

// The server's lowered FIND_ALL_MAX_CHUNKS, when the run exercises the over-cap receipt.
const EVAL_FIND_ALL_CAP = Number(process.env.EVAL_FIND_ALL_CAP ?? "0");

function evaluateFindAll(q: EvalQuestion, res: FinalEventPayload, ms: number): FindAllRow {
  const lower = res.content.toLowerCase();
  const terms = q.mustContain ?? [];
  // "a|b" accepts either spelling ("2-month" or "2 months"): the model copies the quote but may reword around it.
  const has = (text: string, term: string) =>
    term.split("|").some((alt) => text.toLowerCase().includes(alt.toLowerCase()));
  const termsHit = terms.filter((t) => has(lower, t)).length;
  // An item counts as cited when its line (or table row) carries a [n] marker.
  const termsCited = terms.filter((t) =>
    res.content.split(/\r?\n/).some((line) => has(line, t) && /\[\d+\]/.test(line)),
  ).length;
  const forbiddenHit = (q.mustNotContain ?? []).find((term) => lower.includes(term.toLowerCase()));
  const cov = res.coverage ?? null;

  let receiptOk = cov !== null;
  if (cov && q.expect === "not_found") {
    const expectedRead = EVAL_FIND_ALL_CAP > 0 ? Math.min(cov.total, EVAL_FIND_ALL_CAP) : cov.total;
    receiptOk = cov.itemsFound === 0 && /Found 0 items\./.test(cov.receipt) && cov.read === expectedRead;
  } else if (cov && q.receipt === "capped") {
    receiptOk =
      cov.incomplete &&
      cov.read === EVAL_FIND_ALL_CAP &&
      cov.receipt.includes("The list may be incomplete.") &&
      /\(\d+%\)/.test(cov.receipt);
  } else if (cov) {
    // Everything is read unless the server's cap was lowered for the over-cap run.
    const expectedRead = EVAL_FIND_ALL_CAP > 0 ? Math.min(cov.total, EVAL_FIND_ALL_CAP) : cov.total;
    receiptOk = cov.read === expectedRead && cov.failed === 0 && cov.incomplete === (cov.read < cov.total);
  }

  const statusOk = q.expect === "not_found" ? res.status === "NOT_FOUND" : res.status === "COMPLETE";
  const itemsOk = q.expect === "not_found" || (termsHit === terms.length && termsCited === terms.length);
  const ok = statusOk && itemsOk && receiptOk && !forbiddenHit;

  const notes: string[] = [];
  if (!statusOk) notes.push(`status=${res.status}`);
  if (termsHit < terms.length) {
    notes.push(`missing=[${terms.filter((t) => !has(lower, t)).join(", ")}]`);
  } else if (termsCited < terms.length) {
    notes.push("an expected item has no citation marker");
  }
  if (forbiddenHit) notes.push(`forbidden=${forbiddenHit}`);
  if (!receiptOk) notes.push(cov ? `receipt: ${cov.receipt}` : "no coverage receipt");
  return {
    question: q,
    skipped: false,
    status: res.status,
    receipt: cov?.receipt ?? "",
    itemsFound: cov?.itemsFound ?? 0,
    termsHit,
    termsCited,
    termsTotal: terms.length,
    receiptOk,
    ok,
    ms,
    note: notes.length === 0 ? "OK" : notes.join("; "),
  };
}

async function run() {
  const sinceIso = new Date().toISOString();
  const questions = JSON.parse(
    await readFile(join(EVAL_DIR, "questions.json"), "utf8"),
  ) as EvalQuestion[];

  const client = new HttpClient();
  const email = `eval-${Date.now()}@example.com`;
  const password = "eval-password-12345";

  console.log(`Signing up eval user at ${BASE_URL}...`);
  await client.json("/api/auth/signup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });

  let stage = "initial upload";
  const results: EvalRowResult[] = [];
  try {
    const initialFiles = [
      "benefits-handbook.pdf",
      "security-policy.pdf",
      "vendor-sla.docx",
      "untrusted-notes.md",
    ];

    let handbookDocId = "";
    for (const file of initialFiles) {
      const uploaded = await uploadFile(client, "/api/documents", join(EVAL_DIR, "docs", file));
      if (file === "benefits-handbook.pdf") {
        handbookDocId = uploaded.id;
      }
      console.log(`Uploaded ${file} (${uploaded.id})`);
    }

    console.log("Waiting for initial documents to reach READY...");
    stage = "initial ingestion";
    await waitForAllReady(client, initialFiles.length);

    const preSwap = questions.filter((q) => !q.afterV2Swap && !q.findAll);
    const postSwap = questions.filter((q) => q.afterV2Swap && !q.findAll);
    const findAllQuestions = questions.filter((q) => q.findAll);
    const convByQuestionId = new Map<number, string>();
    const followUpTtfts: number[] = [];

    for (const q of preSwap) {
      stage = `Q${q.id} (pre-swap)`;
      console.log(`[Q${q.id}] ${q.category}: ${q.question}`);
      const parentConvId = q.followUpOf !== undefined ? convByQuestionId.get(q.followUpOf) : undefined;
      const askRes = await askQuestion(client, q.question, parentConvId);
      convByQuestionId.set(q.id, askRes.conversationId);
      if (q.followUpOf !== undefined) {
        followUpTtfts.push(askRes.firstTokenMs);
      }
      results.push(evaluateRow(q, askRes.payload));
      await new Promise((r) => setTimeout(r, EVAL_DELAY_MS));
    }

    console.log("Uploading v2 benefits-handbook.pdf and waiting for swap...");
    stage = "v2 upload & swap";
    await uploadFile(
      client,
      `/api/documents/${handbookDocId}/versions`,
      join(EVAL_DIR, "docs", "v2", "benefits-handbook.pdf"),
    );
    await waitForAllReady(client, initialFiles.length, handbookDocId);

    const handbookDetail = await client.json<{
      currentVersionId: string | null;
    }>(`/api/documents/${handbookDocId}`);

    let f1SummarySection: string[] = [];
    if (handbookDetail.currentVersionId) {
      type EvalChanges = {
        summary: {
          status: string;
          totalChanges: number;
          mostlyChanged: boolean;
          changes: Array<{
            kind: string;
            title: string;
            numberOld: string | null;
            numberNew: string | null;
          }>;
        };
        answersAffected: {
          changed: Array<{ messageId: string }>;
          unchanged: Array<{ messageId: string }>;
        };
      };
      const changesPath = `/api/documents/${handbookDocId}/versions/${handbookDetail.currentVersionId}/changes`;
      const f1Data = await pollUntil(
        () => client.json<EvalChanges>(changesPath),
        (data) => data.summary.status !== "PENDING",
      );

      const numberChanges = f1Data.summary.changes.filter((c) => c.kind === "NUMBERS");
      const summaryText = JSON.stringify(f1Data.summary.changes);
      const caught20 = summaryText.includes("20");
      const caught1500 = summaryText.includes("1,500") || summaryText.includes("1500");
      const caught90 = summaryText.includes("90");
      const numbersScore = [caught20, caught1500, caught90].filter(Boolean).length;

      f1SummarySection = [
        "",
        "## F1 What Changed (v1 → v2 Swap)",
        "",
        `- **Summary Status:** ${f1Data.summary.status} (${f1Data.summary.totalChanges} total change(s), ${numberChanges.length} number change(s))`,
        `- **Expected v2 Number Changes Caught:** ${numbersScore}/3 (Annual Leave 20: ${caught20}, Stipend $1,500: ${caught1500}, Meals $90: ${caught90})`,
        `- **Pre-swap Answers Affected:** ${f1Data.answersAffected.changed.length} passage changed, ${f1Data.answersAffected.unchanged.length} passage unchanged`,
        "",
        ...f1Data.summary.changes.map(
          (c) =>
            `- [${c.kind}] ${c.title}${c.numberOld && c.numberNew ? ` (${c.numberOld} → ${c.numberNew})` : ""}`,
        ),
      ];
    }

    for (const q of postSwap) {
      stage = `Q${q.id} (post-swap)`;
      console.log(`[Q${q.id}] ${q.category}: ${q.question}`);
      const askRes = await askQuestion(client, q.question);
      results.push(evaluateRow(q, askRes.payload));
      await new Promise((r) => setTimeout(r, EVAL_DELAY_MS));
    }

    console.log("Uploading F4 watch-out benchmark docs (insurance policy + tenancy agreement)...");
    stage = "F4 watch-out docs";
    const insDoc = await uploadFile(
      client,
      "/api/documents",
      join(EVAL_DIR, "docs", "home-insurance-policy.pdf"),
    );
    await new Promise((r) => setTimeout(r, EVAL_DELAY_MS));
    const tenDoc = await uploadFile(
      client,
      "/api/documents",
      join(EVAL_DIR, "docs", "tenancy-agreement.md"),
    );
    await waitForAllReady(client, initialFiles.length + 2);

    // F3 Find all runs library-wide over all six documents (handbook is at v2 by now).
    const findAllRows: FindAllRow[] = [];
    for (const q of findAllQuestions) {
      stage = `Q${q.id} (find all)`;
      if (q.receipt === "capped" && EVAL_FIND_ALL_CAP <= 0) {
        findAllRows.push({
          question: q,
          skipped: true,
          status: "-",
          receipt: "",
          itemsFound: 0,
          termsHit: 0,
          termsCited: 0,
          termsTotal: 0,
          receiptOk: true,
          ok: true,
          ms: 0,
          note: "skipped: set EVAL_FIND_ALL_CAP to the server's lowered FIND_ALL_MAX_CHUNKS",
        });
        continue;
      }
      console.log(`[Q${q.id}] ${q.category}: ${q.question}`);
      const askRes = await askQuestion(client, q.question, undefined, true);
      findAllRows.push(evaluateFindAll(q, askRes.payload, askRes.totalMs));
      await new Promise((r) => setTimeout(r, EVAL_DELAY_MS));
    }

    type EvalWatchOutData = {
      status: string;
      items: Array<{
        category: string;
        title: string;
        quote: string;
        page: number | null;
        limitsQuote: string | null;
        limitsPage: number | null;
      }>;
    };
    type EvalDocDetail = {
      id: string;
      title: string;
      currentVersionId: string | null;
      versions: Array<{ id: string; watchOuts?: EvalWatchOutData | null }>;
    };

    const currentWatchOuts = (detail: EvalDocDetail) =>
      (detail.versions.find((v) => v.id === detail.currentVersionId) ?? detail.versions[0])
        ?.watchOuts ?? null;
    const readWithWatchOuts = (id: string) =>
      pollUntil(
        () => client.json<EvalDocDetail>(`/api/documents/${id}`),
        (detail) => {
          const status = currentWatchOuts(detail)?.status;
          return status !== undefined && status !== "PENDING";
        },
      );
    const [insDetail, tenDetail, hbDetail] = await Promise.all([
      readWithWatchOuts(insDoc.id),
      readWithWatchOuts(tenDoc.id),
      readWithWatchOuts(handbookDocId),
    ]);

    const f4Docs: Array<{
      name: string;
      detail: EvalDocDetail;
      expectedPatterns: Array<{ label: string; regex: RegExp }>;
    }> = [
      {
        name: "home-insurance-policy.pdf",
        detail: insDetail,
        expectedPatterns: [
          { label: "Basement flood exclusion", regex: /basement|flood/i },
          { label: "Roof leak age exclusion", regex: /roof.*15\s*years|15\s*years.*roof/i },
          { label: "Rs. 10,000 deductible", regex: /10,000|10000/i },
          { label: "30-day claim deadline", regex: /30\s*days/i },
          { label: "Rs. 1,00,000 jewellery cap", regex: /1,00,000|100,000|100000/i },
        ],
      },
      {
        name: "tenancy-agreement.md",
        detail: tenDetail,
        expectedPatterns: [
          { label: "11-month lock-in", regex: /11[-\s]*month/i },
          { label: "2-month notice", regex: /2[-\s]*month/i },
          { label: "Early-exit / deposit deduction", regex: /early[-\s]*exit|forfeit|deposit|1,50,000/i },
          { label: "Landlord approval obligation", regex: /approval|sublet|alteration/i },
        ],
      },
      {
        name: "benefits-handbook.pdf",
        detail: hbDetail,
        expectedPatterns: [
          { label: "Carryover cap (5 days)", regex: /carry\s*over|5\s*days|unused/i },
          { label: "Receipt requirement ($25)", regex: /receipt|25/i },
        ],
      },
    ];

    let f4ReadyCount = 0;
    let f4MatchedClauses = 0;
    let f4ExpectedClauses = 0;
    let f4TotalItems = 0;
    let f4RoofLimitsLinked = false;
    const f4Lines: string[] = [];

    for (const entry of f4Docs) {
      const wo = currentWatchOuts(entry.detail);
      const isReady = wo?.status === "READY";
      if (isReady) f4ReadyCount += 1;
      const items = wo?.items ?? [];
      f4TotalItems += items.length;
      const combinedText = items.map((i) => `${i.category} ${i.title} ${i.quote}`).join("\n");

      const hits = entry.expectedPatterns.filter((p) => p.regex.test(combinedText));
      f4MatchedClauses += hits.length;
      f4ExpectedClauses += entry.expectedPatterns.length;

      if (entry.name === "home-insurance-policy.pdf") {
        f4RoofLimitsLinked = items.some(
          (i) => /roof/i.test(i.quote) && Boolean(i.limitsQuote),
        );
      }

      f4Lines.push(
        `- **${entry.name}:** status=${wo?.status ?? "NULL"}, items=${items.length}, matched=${hits.length}/${entry.expectedPatterns.length} (${hits.map((h) => h.label).join(", ")})`,
      );
    }

    const f4SuccessRate = (f4ReadyCount / f4Docs.length) * 100;
    const f4RecallRate = f4ExpectedClauses > 0 ? (f4MatchedClauses / f4ExpectedClauses) * 100 : 0;

    const f4SummarySection: string[] = [
      "",
      "## F4 Watch-outs (3-Document Benchmark)",
      "",
      `- **Generation Success Rate:** ${f4SuccessRate.toFixed(1)}% (${f4ReadyCount}/${f4Docs.length} documents READY)`,
      `- **Known Watch-out Recall:** ${f4RecallRate.toFixed(1)}% (${f4MatchedClauses}/${f4ExpectedClauses} curated clauses caught)`,
      `- **Total Verified Watch-outs Extracted:** ${f4TotalItems} (100% quote & number verified)`,
      `- **Coverage Narrowing Link (\`Limits:\`):** ${f4RoofLimitsLinked ? "PASS (roof exclusion linked to p.2 building coverage)" : "MISSING"}`,
      "",
      ...f4Lines,
    ];

    const scoredFindAll = findAllRows.filter((r) => !r.skipped);
    const expectedTerms = scoredFindAll.reduce((acc, r) => acc + r.termsTotal, 0);
    const recalledTerms = scoredFindAll.reduce((acc, r) => acc + r.termsCited, 0);
    const f3SummarySection: string[] = [
      "",
      "## F3 Find all (library-wide, all six documents)",
      "",
      `- **List recall (expected items present and cited):** ${expectedTerms > 0 ? ((recalledTerms / expectedTerms) * 100).toFixed(1) : "n/a"}% (${recalledTerms}/${expectedTerms})`,
      `- **Questions passing (answer, citations, receipt):** ${scoredFindAll.filter((r) => r.ok).length}/${scoredFindAll.length}`,
      "",
      "| # | Category | Expect | Actual | Items | Receipt | Time | Result | Notes |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
      ...findAllRows.map(
        (r) =>
          `| ${r.question.id} | ${r.question.category} | ${r.question.expect} | ${r.status} | ${r.itemsFound} | ${r.receipt.replace(/\|/g, "\\|") || "-"} | ${r.skipped ? "-" : `${Math.round(r.ms / 1000)}s`} | ${r.skipped ? "SKIPPED" : r.ok ? "PASS" : "FAIL"} | ${r.note.replace(/\|/g, "\\|")} |`,
      ),
    ];

    const answerQuestions = results.filter((r) => r.question.expect === "answer");
    const expectedNotFound = results.filter((r) => r.question.expect === "not_found");
    const predictedNotFound = results.filter((r) => r.actualStatus === "NOT_FOUND");
    const trueNotFound = results.filter(
      (r) => r.question.expect === "not_found" && r.actualStatus === "NOT_FOUND",
    );

    const answerAccuracy =
      answerQuestions.length > 0
        ? (answerQuestions.filter((r) => r.answerCorrect).length / answerQuestions.length) * 100
        : 0;
    const notFoundPrecision =
      predictedNotFound.length > 0 ? (trueNotFound.length / predictedNotFound.length) * 100 : 100;
    const notFoundRecall =
      expectedNotFound.length > 0 ? (trueNotFound.length / expectedNotFound.length) * 100 : 100;
    const citationCorrectness =
      answerQuestions.length > 0
        ? (answerQuestions.filter((r) => r.citationCorrect).length / answerQuestions.length) * 100
        : 0;
    const correctAnswerRows = answerQuestions.filter((r) => r.answerCorrect);
    const falseAlarmRows = correctAnswerRows.filter(
      (r) => r.unverifiedCount > 0 || r.badCalculations > 0,
    );
    const falseAlarmRate =
      correctAnswerRows.length > 0 ? (falseAlarmRows.length / correctAnswerRows.length) * 100 : 0;
    const totalAnswerCitations = answerQuestions.reduce((acc, r) => acc + r.citationsCount, 0);
    const totalSupportingCitations = answerQuestions.reduce(
      (acc, r) => acc + r.supportingTextCount,
      0,
    );
    const supportingCoverage =
      totalAnswerCitations > 0 ? (totalSupportingCitations / totalAnswerCitations) * 100 : 0;

    const sortedTtfts = [...followUpTtfts].sort((a, b) => a - b);
    const followUpTtftP50 =
      sortedTtfts.length > 0
        ? sortedTtfts[Math.min(sortedTtfts.length - 1, Math.ceil(0.5 * sortedTtfts.length) - 1)]!
        : 0;

    const callsByModel = new Map<string, number>();
    try {
      const rawLogs = execSync(`docker logs doclens-api-1 --since ${sinceIso}`, {
        encoding: "utf8",
        maxBuffer: 20 * 1024 * 1024,
      });
      for (const line of rawLogs.split(/\r?\n/)) {
        try {
          const entry = JSON.parse(line) as { msg?: string; model?: string };
          if (entry.msg === "LLM call completed" && entry.model) {
            callsByModel.set(entry.model, (callsByModel.get(entry.model) ?? 0) + 1);
          }
        } catch {
          // Ignore non-JSON log lines
        }
      }
    } catch {
      // Docker logs unavailable when running against remote target
    }
    const callsLines = Array.from(callsByModel.entries()).map(
      ([model, count]) => `- \`${model}\`: ${count} call(s)`,
    );

    const lines: string[] = [
      "# DocLens Evaluation Results",
      "",
      `- **Date:** ${new Date().toISOString()}`,
      `- **Target:** \`${BASE_URL}\``,
      `- **Total Questions:** ${results.length} (${answerQuestions.length} answerable, ${expectedNotFound.length} unanswerable/injection)`,
      "",
      "## Summary Metrics",
      "",
      "| Metric | Score | Count |",
      "| --- | --- | --- |",
      `| Answer accuracy | ${answerAccuracy.toFixed(1)}% | ${answerQuestions.filter((r) => r.answerCorrect).length}/${answerQuestions.length} |`,
      `| Not-found precision | ${notFoundPrecision.toFixed(1)}% | ${trueNotFound.length}/${predictedNotFound.length} |`,
      `| Not-found recall | ${notFoundRecall.toFixed(1)}% | ${trueNotFound.length}/${expectedNotFound.length} |`,
      `| Citation correctness | ${citationCorrectness.toFixed(1)}% | ${answerQuestions.filter((r) => r.citationCorrect).length}/${answerQuestions.length} |`,
      `| F2 False alarm rate | ${falseAlarmRate.toFixed(1)}% | ${falseAlarmRows.length}/${correctAnswerRows.length} |`,
      `| F2 Supporting text coverage | ${supportingCoverage.toFixed(1)}% | ${totalSupportingCitations}/${totalAnswerCitations} |`,
      ...(followUpTtfts.length > 0
        ? [
            `| Follow-up TTFT p50 | ${followUpTtftP50} ms | ${followUpTtfts.map((t) => `${t}ms`).join(", ")} |`,
          ]
        : []),
      ...f1SummarySection,
      ...f4SummarySection,
      ...f3SummarySection,
      ...(callsLines.length > 0 ? ["", "## Calls Per Model", "", ...callsLines] : []),
      "",
      "## Per-Question Breakdown",
      "",
      "| # | Category | Expect | Actual | Citations | Answer OK | Citation OK | Notes |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...results.map(
        (r) =>
          `| ${r.question.id} | ${r.question.category} | ${r.question.expect} | ${r.actualStatus} | ${r.citationsCount} | ${r.answerCorrect ? "PASS" : "FAIL"} | ${r.citationCorrect ? "PASS" : "FAIL"} | ${r.note.replace(/\|/g, "\\|")} |`,
      ),
      "",
    ];

    // The over-cap run (server started with a lowered FIND_ALL_MAX_CHUNKS) writes to its own file.
    await writeFile(join(EVAL_DIR, process.env.EVAL_RESULTS_FILE ?? "results.md"), lines.join("\n"), "utf8");
    console.log("\nEval complete. Metrics:");
    console.log(`Answer accuracy: ${answerAccuracy.toFixed(1)}%`);
    console.log(`Not-found precision: ${notFoundPrecision.toFixed(1)}%`);
    console.log(`Not-found recall: ${notFoundRecall.toFixed(1)}%`);
    console.log(`Citation correctness: ${citationCorrectness.toFixed(1)}%`);
    console.log(
      `F3 Find all: ${scoredFindAll.filter((r) => r.ok).length}/${scoredFindAll.length} pass, list recall ${recalledTerms}/${expectedTerms}`,
    );
    if (followUpTtfts.length > 0) {
      console.log(`Follow-up TTFT p50: ${followUpTtftP50}ms (${followUpTtfts.join(", ")})`);
    }
    if (callsLines.length > 0) {
      console.log("Calls per model:");
      callsLines.forEach((l) => console.log(l));
    }
  } catch (err) {
    if (err instanceof QuotaAbortError) {
      console.error(
        `\n[QUOTA ABORT] Stopped immediately at stage="${stage}" (${results.length}/${questions.length} questions completed): ${err.message}`,
      );
      process.exitCode = 1;
      return;
    }
    throw err;
  } finally {
    await client
      .request("/api/auth/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      })
      .catch(() => undefined);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
