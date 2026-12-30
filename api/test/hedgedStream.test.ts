import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHedgedStream, type StreamRun } from "../src/lib/hedgedStream.js";

/** Writes `tokens` starting after `delayMs`, one every 100 ms; rejects when aborted. */
function writer(delayMs: number, tokens: string[], failWith?: Error) {
  return vi.fn<StreamRun>(
    (_model, emit, signal) =>
      new Promise((resolve, reject) => {
        const timers = tokens.map((token, i) => setTimeout(() => emit(token), delayMs + i * 100));
        timers.push(
          setTimeout(() => (failWith ? reject(failWith) : resolve()), delayMs + tokens.length * 100),
        );
        signal.addEventListener("abort", () => {
          timers.forEach(clearTimeout);
          reject(new Error("aborted"));
        });
      }),
  );
}

function setup(gemini: StreamRun, openai: StreamRun, extra: { canHedge?: boolean; signal?: AbortSignal } = {}) {
  const tokens: string[] = [];
  const stream = createHedgedStream({
    runs: { gemini, openai },
    models: { gemini: "g", openai: "o" },
    canHedge: true,
    hedgeAfterMs: 8_000,
    onToken: (t) => tokens.push(t),
    ...extra,
  });
  return { stream, tokens };
}

describe("hedged answer stream", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a normal start uses one provider only, even when the answer itself is long", async () => {
    const gemini = writer(0, ["x"]);
    const { stream, tokens } = setup(gemini, writer(7_950, ["a", "b", "c"]));
    const result = stream.run("openai");
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(result).resolves.toBe("abc");
    expect(tokens).toEqual(["a", "b", "c"]);
    expect(gemini).not.toHaveBeenCalled();
  });

  it("the slow one still wins when it speaks first after the second was started", async () => {
    const gemini = writer(5_000, ["x", "y"]);
    const { stream, tokens } = setup(gemini, writer(9_000, ["a", "b"]));
    const result = stream.run("openai");
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(result).resolves.toBe("ab");
    expect(tokens).toEqual(["a", "b"]);
    expect(gemini.mock.calls[0]?.[2].aborted).toBe(true);
  });

  it("a failing second provider does not hurt a slow first one", async () => {
    const { stream } = setup(writer(0, [], new Error("quota")), writer(26_000, ["a"]));
    const result = stream.run("openai");
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(result).resolves.toBe("a");
  });

  it("first fails while the second is running: the caller's fallback joins it, no second start", async () => {
    const gemini = writer(5_000, ["x"]);
    const { stream } = setup(gemini, writer(9_000, [], new Error("503")));
    const first = stream.run("openai");
    const failed = expect(first).rejects.toThrow("503");
    await vi.advanceTimersByTimeAsync(9_000);
    await failed;
    expect(stream.hasEmitted()).toBe(false);
    const second = stream.run("gemini");
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(second).resolves.toBe("x");
    expect(gemini).toHaveBeenCalledTimes(1);
  });

  it("the winner breaking mid-answer is an error, not a restart", async () => {
    const { stream, tokens } = setup(writer(500, ["x"], new Error("reset")), writer(60_000, ["a"]));
    const failed = expect(stream.run("openai")).rejects.toThrow("reset");
    await vi.advanceTimersByTimeAsync(20_000);
    await failed;
    expect(tokens).toEqual(["x"]);
    expect(stream.hasEmitted()).toBe(true);
  });

  it("Stop aborts both providers", async () => {
    const stop = new AbortController();
    const gemini = writer(20_000, ["x"]);
    const openai = writer(20_000, ["a"]);
    const { stream, tokens } = setup(gemini, openai, { signal: stop.signal });
    const failed = expect(stream.run("openai")).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(9_000);
    stop.abort();
    await failed;
    expect(gemini.mock.calls[0]?.[2].aborted).toBe(true);
    expect(openai.mock.calls[0]?.[2].aborted).toBe(true);
    expect(tokens).toEqual([]);
  });

  it("with one usable provider nothing is started twice", async () => {
    const gemini = writer(0, ["x"]);
    const { stream } = setup(gemini, writer(26_000, ["a"]), { canHedge: false });
    const result = stream.run("openai");
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(result).resolves.toBe("a");
    expect(gemini).not.toHaveBeenCalled();
  });
});
