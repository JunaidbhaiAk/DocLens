import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockStreamAnswer, mockEmbedQuery } = vi.hoisted(() => ({
  mockStreamAnswer: vi.fn(),
  mockEmbedQuery: vi.fn(),
}));

vi.mock("../src/lib/embeddings.js", async () => {
  const { fakeEmbedText, fakeEmbedAlt } = await import("./fakes.js");
  return {
    embedDocuments: vi.fn(async (texts: string[]) => ({
      primary: texts.map(fakeEmbedText),
      alt: texts.map(fakeEmbedAlt),
    })),
    embedQuery: mockEmbedQuery,
    l2Normalize: (vec: number[]) => vec,
  };
});

vi.mock("../src/lib/llm.js", () => ({
  generateOverview: vi.fn(async () => null),
  transcribePage: vi.fn(async () => ({ text: "text", provider: "gemini" as const })),
  rewriteQuery: vi.fn(async (_history: unknown, q: string) => q),
  streamAnswer: mockStreamAnswer,
  summarizeVersionChanges: vi.fn(async () => []),
  extractWatchOuts: vi.fn(async () => []),
  isDailyQuotaError: vi.fn(() => false),
}));

import { app } from "../src/app.js";
import { NOT_FOUND_MESSAGE } from "../src/chat/citations.js";
import { getSmallLibraryChunks, getSmallScopeChunks } from "../src/chat/retrieval.js";
import { env } from "../src/env.js";
import { runIngestionPipeline } from "../src/ingestion/pipeline.js";
import { prisma } from "../src/lib/prisma.js";
import { fakeEmbedText } from "./fakes.js";
import { resetDb, signupUser } from "./helpers.js";

// Shares no words with the document, so vector similarity is ~0 and the keyword leg is empty.
const LOW_SIMILARITY_QUESTION = "who sent this correspondence";

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  return raw
    .split(/\r?\n\r?\n/)
    .filter((b) => b.trim().length > 0)
    .map((block) => {
      let event = "message";
      let dataStr = "";
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) {
          event = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataStr += line.slice(5).trim();
        }
      }
      return { event, data: dataStr ? JSON.parse(dataStr) : null };
    });
}

interface FinalData {
  status: string;
  content: string;
  citations: unknown[];
}

function finalOf(raw: string): FinalData {
  const evt = parseSseEvents(raw).find((e) => e.event === "final");
  if (!evt) {
    throw new Error("no final event");
  }
  return evt.data as FinalData;
}

function stagesOf(raw: string): string[] {
  return parseSseEvents(raw)
    .filter((e) => e.event === "status")
    .map((e) => (e.data as { stage: string }).stage);
}

function answerWith(text: string) {
  mockStreamAnswer.mockImplementation(async ({ onToken }: { onToken: (t: string) => void }) => {
    onToken(text);
    return text;
  });
}

async function uploadAndIngest(userCookies: string[], text: string, name = "letter.md") {
  const upload = await request(app)
    .post("/api/documents")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", userCookies)
    .attach("file", Buffer.from(text, "utf8"), name);
  expect(upload.status).toBe(201);
  await runIngestionPipeline(upload.body.latestVersion.id as string);
  return upload.body.id as string;
}

async function startChat(userCookies: string[], scopeDocumentIds: string[]) {
  const conv = await request(app)
    .post("/api/conversations")
    .set("Origin", env.WEB_ORIGIN)
    .set("Cookie", userCookies)
    .send({ scopeDocumentIds });
  expect(conv.status).toBe(201);
  return (question: string) =>
    request(app)
      .post(`/api/conversations/${conv.body.id as string}/messages`)
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", userCookies)
      .send({ question });
}

describe("TECH-04 small scoped documents are answered from the whole document", () => {
  const mutableEnv = env as unknown as { SMALL_SCOPE_MAX_TOKENS: number };
  const origMax = env.SMALL_SCOPE_MAX_TOKENS;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    mutableEnv.SMALL_SCOPE_MAX_TOKENS = origMax;
    mockEmbedQuery.mockImplementation(async (text: string) => ({
      column: "embedding" as const,
      vector: fakeEmbedText(text),
    }));
    answerWith("The letter is from Acme Corp [1].");
  });

  afterAll(async () => {
    mutableEnv.SMALL_SCOPE_MAX_TOKENS = origMax;
    await resetDb();
    await prisma.$disconnect();
  });

  const LETTER = "# Letter\n\nAcme Corp writes about facsimile transmission of invoices.";

  it("1. below-threshold question: the model is called with the chunk and a cited answer is COMPLETE", async () => {
    const user = await signupUser("ss1@example.com");
    const docId = await uploadAndIngest(user.cookies, LETTER);
    const ask = await startChat(user.cookies, [docId]);

    const res = await ask(LOW_SIMILARITY_QUESTION);
    const final = finalOf(res.text);

    expect(mockStreamAnswer).toHaveBeenCalledTimes(1);
    const call = mockStreamAnswer.mock.calls[0]?.[0] as { sourcesBlock: string };
    expect(call.sourcesBlock).toContain("Acme Corp writes about facsimile");
    expect(final.status).toBe("COMPLETE");
    expect(final.citations).toHaveLength(1);
    const stages = stagesOf(res.text);
    expect(stages).toEqual(["searching", "found", "writing", "verifying"]);
    expect(stages).not.toContain("notFound");
  });

  it("2. the model replies with the not-found message -> NOT_FOUND", async () => {
    answerWith(NOT_FOUND_MESSAGE);
    const user = await signupUser("ss2@example.com");
    const docId = await uploadAndIngest(user.cookies, LETTER);
    const ask = await startChat(user.cookies, [docId]);

    const final = finalOf((await ask("What is the annual leave policy?")).text);

    expect(mockStreamAnswer).toHaveBeenCalledTimes(1);
    expect(final.status).toBe("NOT_FOUND");
    expect(final.content).toBe(NOT_FOUND_MESSAGE);
    expect(final.citations).toHaveLength(0);
  });

  it("3. the model answers without a valid citation -> NOT_FOUND via the validator", async () => {
    answerWith("It is from Acme Corp. Also see [7].");
    const user = await signupUser("ss3@example.com");
    const docId = await uploadAndIngest(user.cookies, LETTER);
    const ask = await startChat(user.cookies, [docId]);

    const final = finalOf((await ask(LOW_SIMILARITY_QUESTION)).text);

    expect(mockStreamAnswer).toHaveBeenCalledTimes(1);
    expect(final.status).toBe("NOT_FOUND");
    expect(final.content).toBe(NOT_FOUND_MESSAGE);
    expect(final.citations).toHaveLength(0);
  });

  it("4. scope over SMALL_SCOPE_MAX_TOKENS -> old behaviour, the threshold gate refuses", async () => {
    mutableEnv.SMALL_SCOPE_MAX_TOKENS = 1;
    const user = await signupUser("ss4@example.com");
    const docId = await uploadAndIngest(user.cookies, LETTER);
    const ask = await startChat(user.cookies, [docId]);

    const res = await ask(LOW_SIMILARITY_QUESTION);

    expect(mockStreamAnswer).not.toHaveBeenCalled();
    expect(finalOf(res.text).status).toBe("NOT_FOUND");
    expect(stagesOf(res.text)).toContain("notFound");
  });

  it("5. library-wide chat over SMALL_SCOPE_MAX_TOKENS -> old behaviour, the threshold gate refuses", async () => {
    mutableEnv.SMALL_SCOPE_MAX_TOKENS = 1;
    const user = await signupUser("ss5@example.com");
    await uploadAndIngest(user.cookies, LETTER);
    const ask = await startChat(user.cookies, []);

    const res = await ask(LOW_SIMILARITY_QUESTION);

    expect(mockStreamAnswer).not.toHaveBeenCalled();
    expect(finalOf(res.text).status).toBe("NOT_FOUND");
    expect(stagesOf(res.text)).toContain("notFound");
  });

  it("5b. TECH-06 F4: library-wide chat with one small document answers a low-similarity question", async () => {
    const user = await signupUser("ss5b@example.com");
    await uploadAndIngest(user.cookies, LETTER);
    const ask = await startChat(user.cookies, []);

    const res = await ask(LOW_SIMILARITY_QUESTION);
    const final = finalOf(res.text);

    expect(mockStreamAnswer).toHaveBeenCalledTimes(1);
    const call = mockStreamAnswer.mock.calls[0]?.[0] as { sourcesBlock: string };
    expect(call.sourcesBlock).toContain("Acme Corp writes about facsimile");
    expect(final.status).toBe("COMPLETE");
    expect(final.citations).toHaveLength(1);
    expect(stagesOf(res.text)).not.toContain("notFound");
  });

  it("5c. library-wide small library: an answer without a valid citation is still NOT_FOUND", async () => {
    answerWith("It is from Acme Corp.");
    const user = await signupUser("ss5c@example.com");
    await uploadAndIngest(user.cookies, LETTER);
    const ask = await startChat(user.cookies, []);

    const final = finalOf((await ask(LOW_SIMILARITY_QUESTION)).text);

    expect(mockStreamAnswer).toHaveBeenCalledTimes(1);
    expect(final.status).toBe("NOT_FOUND");
    expect(final.content).toBe(NOT_FOUND_MESSAGE);
  });

  it("5d. library-wide small library never sends another user's documents", async () => {
    const alice = await signupUser("ss5d-a@example.com");
    const bob = await signupUser("ss5d-b@example.com");
    await uploadAndIngest(alice.cookies, LETTER);
    await uploadAndIngest(bob.cookies, "# Secret\n\nBob private payroll figures are confidential.", "bob.md");
    const ask = await startChat(alice.cookies, []);

    await ask(LOW_SIMILARITY_QUESTION);

    const call = mockStreamAnswer.mock.calls[0]?.[0] as { sourcesBlock: string };
    expect(call.sourcesBlock).toContain("Acme Corp");
    expect(call.sourcesBlock).not.toContain("payroll");
    const own = await getSmallLibraryChunks(alice.id, 3000);
    expect(own).toHaveLength(1);
    expect(own?.map((c) => c.content).join(" ")).not.toContain("payroll");
    expect(await getSmallLibraryChunks(alice.id, 1)).toBeNull();
    const bobOnly = await getSmallLibraryChunks(bob.id, 3000);
    expect(bobOnly).toHaveLength(1);
    expect(bobOnly?.[0]?.content).toContain("payroll");
  });

  it("6. every embedding provider down + small scope -> still answers", async () => {
    mockEmbedQuery.mockResolvedValue(null);
    const user = await signupUser("ss6@example.com");
    const docId = await uploadAndIngest(user.cookies, LETTER);
    const ask = await startChat(user.cookies, [docId]);

    const final = finalOf((await ask(LOW_SIMILARITY_QUESTION)).text);

    expect(mockStreamAnswer).toHaveBeenCalledTimes(1);
    expect(final.status).toBe("COMPLETE");
    expect(final.citations).toHaveLength(1);
  });

  it("7. getSmallScopeChunks respects userId and the token cap", async () => {
    const alice = await signupUser("ss7a@example.com");
    const bob = await signupUser("ss7b@example.com");
    const aliceDoc = await uploadAndIngest(alice.cookies, LETTER);

    const own = await getSmallScopeChunks(alice.id, [aliceDoc], 3000);
    expect(own).toHaveLength(1);
    expect(own?.[0]?.content).toContain("Acme Corp");
    expect(own?.[0]?.documentId).toBe(aliceDoc);

    expect(await getSmallScopeChunks(bob.id, [aliceDoc], 3000)).toBeNull();
    expect(await getSmallScopeChunks(alice.id, [aliceDoc], 1)).toBeNull();
    expect(await getSmallScopeChunks(alice.id, [], 3000)).toBeNull();
  });

  it("7b. a chat cannot send another user's chunks even if it was scoped to their document id", async () => {
    const alice = await signupUser("ss7c@example.com");
    const bob = await signupUser("ss7d@example.com");
    const aliceDoc = await uploadAndIngest(alice.cookies, LETTER);

    const forbidden = await request(app)
      .post("/api/conversations")
      .set("Origin", env.WEB_ORIGIN)
      .set("Cookie", bob.cookies)
      .send({ scopeDocumentIds: [aliceDoc] });
    expect(forbidden.status).toBe(404);
    expect(mockStreamAnswer).not.toHaveBeenCalled();
  });
});
