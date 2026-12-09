import { useCallback, useEffect, useRef, useState } from 'react';
import { createIdleSnapshot } from './core/builder.js';
import { iterateDecodedText, resolveStreamSource } from './core/stream-source.js';
import {
  createStreamParser,
  getFieldState,
  isFieldComplete,
  type StreamJsonParser,
} from './stream.js';
import { streamSseTokens, type SseOptions, type SseStreamSource } from './sse.js';
import type {
  FieldMap,
  FieldState,
  InferSchemaOrFallback,
  JsonPatchOp,
  JsonStreamSnapshot,
  ParseOptions,
  StandardSchemaV1,
  ValidationResult,
} from './types.js';

export interface UseStreamingJsonOptions<
  TSchema extends StandardSchemaV1 | undefined = StandardSchemaV1 | undefined,
> extends ParseOptions<TSchema> {
  /** Called whenever a field newly transitions to 'complete'. */
  onFieldComplete?: (
    path: string,
    snapshot: JsonStreamSnapshot<InferSchemaOrFallback<TSchema, unknown>>,
  ) => void;
  /** Called when parsing finishes with a complete, valid result. */
  onComplete?: (
    snapshot: JsonStreamSnapshot<InferSchemaOrFallback<TSchema, unknown>>,
  ) => void;
  /** Called when an error occurs (parse error, schema failure, or stream read error). */
  onError?: (error: Error) => void;
}

export interface UseStreamingJsonResult<TData> {
  snapshot: JsonStreamSnapshot<TData>;
  data: TData | undefined;
  hasValue: boolean;
  complete: boolean;
  isStreaming: boolean;
  status: JsonStreamSnapshot<TData>['status'];
  fields: FieldMap;
  completedFields: string[];
  changedPaths: string[];
  patches: JsonPatchOp[];
  error: Error | null;
  validation: ValidationResult<TData> | undefined;
  feed: (chunk: string) => JsonStreamSnapshot<TData>;
  finish: () => Promise<JsonStreamSnapshot<TData>>;
  consume: (
    source: SseStreamSource,
    sseOptions?: Omit<SseOptions, 'signal'> & { sse?: boolean },
  ) => Promise<JsonStreamSnapshot<TData>>;
  abort: () => void;
  reset: () => void;
  getFieldState: (path: string) => FieldState;
  isFieldComplete: (path: string) => boolean;
}

/**
 * React hook for rendering streaming structured JSON with per-field completeness
 * guarantees, diff patches, SSE consumption, and Standard Schema validation.
 */
export function useStreamingJson<
  TData = unknown,
  TSchema extends StandardSchemaV1 | undefined = undefined,
>(
  options?: UseStreamingJsonOptions<TSchema>,
): UseStreamingJsonResult<InferSchemaOrFallback<TSchema, TData>> {
  type Output = InferSchemaOrFallback<TSchema, TData>;

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const parserRef = useRef<StreamJsonParser<Output> | null>(null);
  if (!parserRef.current) {
    parserRef.current = createStreamParser<TData, TSchema>(options);
  }

  const abortRef = useRef<AbortController | null>(null);

  const [snapshot, setSnapshot] = useState<JsonStreamSnapshot<Output>>(() =>
    createIdleSnapshot<Output>(),
  );

  const notifyCallbacks = useCallback((next: JsonStreamSnapshot<Output>) => {
    const opts = optionsRef.current;
    if (!opts) return;

    if (opts.onFieldComplete && next.completedFields.length > 0) {
      for (const path of next.completedFields) {
        opts.onFieldComplete(
          path,
          next as JsonStreamSnapshot<InferSchemaOrFallback<TSchema, unknown>>,
        );
      }
    }

    if (next.error && opts.onError) {
      opts.onError(next.error);
    }
  }, []);

  const feed = useCallback(
    (chunk: string): JsonStreamSnapshot<Output> => {
      const next = parserRef.current!.feed(chunk);
      setSnapshot(next);
      notifyCallbacks(next);
      return next;
    },
    [notifyCallbacks],
  );

  const finish = useCallback(async (): Promise<JsonStreamSnapshot<Output>> => {
    const next = await parserRef.current!.finishAsync();
    setSnapshot(next);
    notifyCallbacks(next);
    if (next.complete && !next.error) {
      optionsRef.current?.onComplete?.(
        next as JsonStreamSnapshot<InferSchemaOrFallback<TSchema, unknown>>,
      );
    }
    return next;
  }, [notifyCallbacks]);

  const abort = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const reset = useCallback(() => {
    abort();
    parserRef.current = createStreamParser<TData, TSchema>(optionsRef.current);
    setSnapshot(createIdleSnapshot<Output>());
  }, [abort]);

  const consume = useCallback(
    async (
      source: SseStreamSource,
      consumeOptions?: Omit<SseOptions, 'signal'> & { sse?: boolean },
    ): Promise<JsonStreamSnapshot<Output>> => {
      abort();
      const controller = new AbortController();
      abortRef.current = controller;

      parserRef.current = createStreamParser<TData, TSchema>(optionsRef.current);
      setSnapshot(createIdleSnapshot<Output>());

      let lastReportedError: Error | null = null;
      const trackError = (err: Error) => {
        lastReportedError = err;
      };

      try {
        if (consumeOptions?.sse ?? true) {
          for await (const token of streamSseTokens(source, {
            ...consumeOptions,
            signal: controller.signal,
          })) {
            if (controller.signal.aborted) break;
            const snap = feed(token);
            if (snap.error) trackError(snap.error);
          }
        } else {
          const stream = resolveStreamSource(source);

          for await (const text of iterateDecodedText(stream, controller.signal)) {
            if (controller.signal.aborted) break;
            const snap = feed(text);
            if (snap.error) trackError(snap.error);
          }
        }

        const finalSnap = await finish();
        if (finalSnap.error) trackError(finalSnap.error);
        return finalSnap;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        setSnapshot((prev) => ({
          ...prev,
          status: 'error',
          error,
        }));
        if (error !== lastReportedError) {
          optionsRef.current?.onError?.(error);
        }
        throw error;
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [abort, feed, finish],
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const checkFieldState = useCallback(
    (path: string): FieldState => getFieldState(snapshot, path),
    [snapshot],
  );

  const checkFieldComplete = useCallback(
    (path: string): boolean => isFieldComplete(snapshot, path),
    [snapshot],
  );

  return {
    snapshot,
    data: snapshot.data,
    hasValue: snapshot.hasValue,
    complete: snapshot.complete,
    isStreaming: snapshot.status === 'streaming',
    status: snapshot.status,
    fields: snapshot.fields,
    completedFields: snapshot.completedFields,
    changedPaths: snapshot.changedPaths,
    patches: snapshot.patches,
    error: snapshot.error,
    validation: snapshot.validation,
    feed,
    finish,
    consume,
    abort,
    reset,
    getFieldState: checkFieldState,
    isFieldComplete: checkFieldComplete,
  };
}
