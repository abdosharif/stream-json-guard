import { iterateDecodedText, resolveStreamSource } from './core/stream-source.js';
import { streamSseTokens, type SseOptions, type SseStreamSource } from './sse.js';
import { createStreamParser } from './stream.js';
import type {
  InferSchemaOrFallback,
  JsonStreamSnapshot,
  ParseOptions,
  StandardSchemaV1,
} from './types.js';

type ConsumeOptions = Omit<SseOptions, 'signal'> & { sse?: boolean };

export interface StreamingJsonStore<TData> {
  subscribe(
    run: (snapshot: JsonStreamSnapshot<TData>) => void,
    invalidate?: () => void,
  ): () => void;
  feed(chunk: string): JsonStreamSnapshot<TData>;
  finish(): Promise<JsonStreamSnapshot<TData>>;
  consume(source: SseStreamSource, options?: ConsumeOptions): Promise<JsonStreamSnapshot<TData>>;
  abort(): void;
  reset(): void;
}

/** A Svelte readable store of parser snapshots, with no framework runtime imports. */
export function createStreamingJsonStore<
  TData = unknown,
  TSchema extends StandardSchemaV1 | undefined = undefined,
>(
  options?: ParseOptions<TSchema>,
): StreamingJsonStore<InferSchemaOrFallback<TSchema, TData>> {
  type Snapshot = JsonStreamSnapshot<InferSchemaOrFallback<TSchema, TData>>;
  const subscribers = new Set<{ run: (value: Snapshot) => void; invalidate?: () => void }>();
  let parser = createStreamParser<TData, TSchema>(options);
  let current = parser.snapshot();
  let active: AbortController | undefined;

  function publish(next: Snapshot): Snapshot {
    current = next;
    const listeners = [...subscribers];
    for (const listener of listeners) listener.invalidate?.();
    for (const listener of listeners) {
      if (current !== next) break; // A subscriber may have reset the store.
      if (subscribers.has(listener)) listener.run(next);
    }
    return next;
  }

  function abort(): void {
    active?.abort();
    active = undefined;
  }

  function reset(): void {
    abort();
    // Keep an outstanding async validation on its own parser.
    parser = createStreamParser<TData, TSchema>(options);
    publish(parser.snapshot());
  }

  async function consume(source: SseStreamSource, opts?: ConsumeOptions): Promise<Snapshot> {
    abort();
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    const session = createStreamParser<TData, TSchema>(options);
    parser = session;
    try {
      publish(session.snapshot());
      if (signal.aborted) return session.snapshot();
      const chunks = opts?.sse === false
        ? iterateDecodedText(resolveStreamSource(source), signal)
        : streamSseTokens(source, { ...opts, signal });
      for await (const chunk of chunks) {
        if (signal.aborted) break;
        publish(session.feed(chunk));
        if (signal.aborted) break;
      }
      if (signal.aborted) return session.snapshot();
      const result = await session.finishAsync();
      return signal.aborted ? result : publish(result);
    } catch (cause) {
      if (signal.aborted) return session.snapshot();
      const error = cause instanceof Error ? cause : new Error(String(cause));
      publish({ ...current, status: 'error', error });
      throw error;
    } finally {
      if (active === controller) active = undefined;
    }
  }

  return {
    subscribe(run, invalidate) {
      const listener = { run, invalidate };
      subscribers.add(listener);
      run(current);
      return () => {
        subscribers.delete(listener);
      };
    },
    feed: (chunk) => publish(parser.feed(chunk)),
    async finish() {
      const session = parser;
      const result = await session.finishAsync();
      return session === parser ? publish(result) : result;
    },
    consume,
    abort,
    reset,
  };
}
