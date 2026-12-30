import { logger } from "./logger.js";
import { otherProvider, type Provider } from "./providerHealth.js";

/** Writes one answer. Must stop when `signal` aborts. */
export type StreamRun = (
  model: string,
  emit: (text: string) => void,
  signal: AbortSignal,
) => Promise<void>;

export interface HedgedStreamOptions {
  runs: Record<Provider, StreamRun>;
  models: Record<Provider, string>;
  /** False when only one provider can answer; then nothing is ever started twice. */
  canHedge: boolean;
  /** How long the first provider may stay silent before the other one is started as well. */
  hedgeAfterMs: number;
  onToken: (text: string) => void;
  /** The caller's own abort (stop button). */
  signal?: AbortSignal;
}

export interface HedgedStream {
  /** Get the answer, starting with this provider. A provider never runs twice for one answer. */
  run: (provider: Provider) => Promise<string>;
  hasEmitted: () => boolean;
  /** Abort whatever is still running. Always call it when done. */
  dispose: () => void;
}

/**
 * A free provider sometimes needs half a minute for its first word. Aborting it would turn a slow
 * answer into an error whenever the other provider is really down, so both run side by side instead:
 * the first one to write a token owns the reply and the other is aborted. Two providers can never
 * mix their text in one reply.
 */
export function createHedgedStream(opts: HedgedStreamOptions): HedgedStream {
  let winner: Provider | null = null;
  let fullText = "";
  let announceWinner: () => void = () => undefined;
  const won = new Promise<void>((resolve) => {
    announceWinner = resolve;
  });
  const started = new Map<Provider, { promise: Promise<void>; controller: AbortController }>();

  const emitFrom = (provider: Provider) => (text: string) => {
    if (winner === null) {
      winner = provider;
      announceWinner();
      started.get(otherProvider(provider))?.controller.abort();
    }
    if (winner === provider) {
      fullText += text;
      opts.onToken(text);
    }
  };

  const start = (provider: Provider): Promise<void> => {
    const existing = started.get(provider);
    if (existing) {
      return existing.promise;
    }
    const controller = new AbortController();
    const signal = opts.signal
      ? AbortSignal.any([opts.signal, controller.signal])
      : controller.signal;
    const promise = opts.runs[provider](opts.models[provider], emitFrom(provider), signal);
    started.set(provider, { promise, controller });
    return promise;
  };

  const run = async (provider: Provider): Promise<string> => {
    const own = start(provider);
    const other = otherProvider(provider);
    const timer =
      opts.canHedge && !started.has(other)
        ? setTimeout(() => {
            if (winner !== null || opts.signal?.aborted) {
              return;
            }
            logger.warn({ slow: provider, hedgeAfterMs: opts.hedgeAfterMs }, "Slow answer start");
            // Its failure only matters if `provider` fails too; then run(other) reports it.
            start(other).catch(() => undefined);
          }, opts.hedgeAfterMs)
        : undefined;
    try {
      await Promise.race([own, won]).catch((err: unknown) => {
        // Losing the race aborts `own`; that is not an error.
        if (winner === null || winner === provider) {
          throw err;
        }
      });
      await start(winner ?? provider);
      return fullText;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    run,
    hasEmitted: () => winner !== null,
    dispose: () => {
      for (const { controller } of started.values()) {
        controller.abort();
      }
    },
  };
}
