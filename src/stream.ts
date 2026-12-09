import {
  applyAsyncValidation,
  applySyncValidation,
  buildSnapshotFromParsed,
  createIdleSnapshot,
  parseOnce,
  resolveParseConfig,
  type ResolvedParseConfig,
} from './core/builder.js';
import { normalizeFieldPath } from './core/path.js';
import { iterateDecodedText } from './core/stream-source.js';
import type {
  FieldState,
  GuardStreamOptions,
  InferSchemaOrFallback,
  JsonStreamSnapshot,
  ParseOptions,
  StandardSchemaV1,
} from './types.js';

export interface StreamJsonParser<TData = unknown> {
  /** Feed a new text chunk and receive the updated snapshot with diffs & completeness states. */
  feed(chunk: string): JsonStreamSnapshot<TData>;
  /** Finalize the stream synchronously and validate against any sync Standard Schema. */
  finish(): JsonStreamSnapshot<TData>;
  /** Finalize the stream asynchronously (supports both sync and async Standard Schema validators). */
  finishAsync(): Promise<JsonStreamSnapshot<TData>>;
  /** Return the latest snapshot without mutating parser state. */
  snapshot(): JsonStreamSnapshot<TData>;
  /** Clear buffered text and reset parser back to idle state. */
  reset(): void;
}

/**
 * Parse a partial or complete JSON string (including LLM markdown fences/prose)
 * in a single synchronous call.
 */
export function parsePartialJson<
  TData = unknown,
  TSchema extends StandardSchemaV1 | undefined = undefined,
>(
  input: string,
  options?: ParseOptions<TSchema>,
): JsonStreamSnapshot<InferSchemaOrFallback<TSchema, TData>> {
  type Output = InferSchemaOrFallback<TSchema, TData>;
  const config = resolveParseConfig(options);
  const parsed = parseOnce(input, config, false);
  const { snapshot } = buildSnapshotFromParsed<Output>(parsed, input, null);
  return applySyncValidation(
    snapshot,
    config as ResolvedParseConfig<StandardSchemaV1 | undefined>,
    false,
  );
}

/**
 * Create a stateful incremental parser ideal for token-by-token LLM streaming.
 */
export function createStreamParser<
  TData = unknown,
  TSchema extends StandardSchemaV1 | undefined = undefined,
>(
  options?: ParseOptions<TSchema>,
): StreamJsonParser<InferSchemaOrFallback<TSchema, TData>> {
  type Output = InferSchemaOrFallback<TSchema, TData>;
  const config = resolveParseConfig(options);
  let rawBuffer = '';
  let current: JsonStreamSnapshot<Output> = createIdleSnapshot<Output>();

  function parseAndBuild(isFinished: boolean): JsonStreamSnapshot<Output> {
    const parsed = parseOnce(rawBuffer, config, isFinished);
    const { snapshot } = buildSnapshotFromParsed<Output>(
      parsed,
      rawBuffer,
      current,
    );
    return snapshot;
  }

  return {
    feed(chunk: string): JsonStreamSnapshot<Output> {
      if (!chunk) {
        return {
          ...current,
          completedFields: [],
          changedPaths: [],
          patches: [],
        };
      }

      rawBuffer += chunk;

      // In auto-extraction mode, once the root JSON value closed cleanly without errors,
      // trailing markdown fences or LLM commentary do not alter parsed JSON state.
      if (
        current.complete &&
        !current.error &&
        config.extractJson === 'auto'
      ) {
        current = {
          ...current,
          rawBuffer,
          completedFields: [],
          changedPaths: [],
          patches: [],
        };
        return current;
      }

      const next = parseAndBuild(false);
      current = applySyncValidation(
        next,
        config as ResolvedParseConfig<StandardSchemaV1 | undefined>,
        true,
      );
      return current;
    },

    finish(): JsonStreamSnapshot<Output> {
      if (
        current.complete &&
        !current.error &&
        (current.validation !== undefined || !config.schema)
      ) {
        current = {
          ...current,
          completedFields: [],
          changedPaths: [],
          patches: [],
        };
        return current;
      }

      const base =
        current.complete && !current.error
          ? {
              ...current,
              completedFields: [],
              changedPaths: [],
              patches: [],
            }
          : parseAndBuild(true);

      current = applySyncValidation(
        base,
        config as ResolvedParseConfig<StandardSchemaV1 | undefined>,
        false,
      );
      return current;
    },

    async finishAsync(): Promise<JsonStreamSnapshot<Output>> {
      if (
        current.complete &&
        !current.error &&
        (current.validation !== undefined || !config.schema)
      ) {
        current = {
          ...current,
          completedFields: [],
          changedPaths: [],
          patches: [],
        };
        return current;
      }

      const base =
        current.complete && !current.error
          ? {
              ...current,
              completedFields: [],
              changedPaths: [],
              patches: [],
            }
          : parseAndBuild(true);

      current = await applyAsyncValidation(
        base,
        config as ResolvedParseConfig<StandardSchemaV1 | undefined>,
      );
      return current;
    },

    snapshot(): JsonStreamSnapshot<Output> {
      return current;
    },

    reset(): void {
      rawBuffer = '';
      current = createIdleSnapshot<Output>();
    },
  };
}

/**
 * AsyncIterable / ReadableStream wrapper that emits live parsed snapshots,
 * completeness states, JSON diffs, and validates final output against a Standard Schema.
 */
export async function* guardStream<
  TData = unknown,
  TSchema extends StandardSchemaV1 | undefined = undefined,
>(
  source:
    | AsyncIterable<string | Uint8Array>
    | ReadableStream<string | Uint8Array>,
  options?: GuardStreamOptions<TSchema>,
): AsyncGenerator<
  JsonStreamSnapshot<InferSchemaOrFallback<TSchema, TData>>,
  JsonStreamSnapshot<InferSchemaOrFallback<TSchema, TData>>,
  void
> {
  type Output = InferSchemaOrFallback<TSchema, TData>;
  const emitMode = options?.emit ?? 'all';
  const parser = createStreamParser<TData, TSchema>(options);
  let lastYieldedSignature: string | null = null;
  let lastYielded: JsonStreamSnapshot<Output> | null = null;

  function shouldYield(snap: JsonStreamSnapshot<Output>): boolean {
    if (emitMode === 'final') return false;
    if (emitMode === 'all') return true;
    const signature = `${snap.status}:${snap.complete}:${snap.repairedJson ?? ''}:${Object.entries(snap.fields).map(([k, v]) => `${k}=${v}`).join('|')}`;
    if (
      snap.changedPaths.length > 0 ||
      snap.completedFields.length > 0 ||
      snap.status === 'error' ||
      signature !== lastYieldedSignature
    ) {
      lastYieldedSignature = signature;
      return true;
    }
    return false;
  }

  for await (const textChunk of iterateDecodedText(source)) {
    const snap = parser.feed(textChunk);
    if (shouldYield(snap)) {
      lastYielded = snap;
      yield snap;
    }
  }

  const finalSnap = await parser.finishAsync();
  const hasMeaningfulFinalChange =
    !lastYielded ||
    finalSnap.status !== lastYielded.status ||
    finalSnap.complete !== lastYielded.complete ||
    finalSnap.validation !== lastYielded.validation ||
    finalSnap.error !== lastYielded.error ||
    finalSnap.completedFields.length > 0 ||
    finalSnap.changedPaths.length > 0;

  if (emitMode === 'final' || hasMeaningfulFinalChange) {
    yield finalSnap;
  }

  return finalSnap;
}

/**
 * Inspect completeness status for a specific path (supports dot-bracket paths like
 * "items[0].name" and JSON Pointers like "/items/0/name").
 */
export function getFieldState(
  snapshot: Pick<JsonStreamSnapshot<unknown>, 'fields'>,
  path: string,
): FieldState {
  const normalized = normalizeFieldPath(path);
  return snapshot.fields[normalized] ?? 'pending';
}

/** Convenience helper checking whether a specific path has finished streaming. */
export function isFieldComplete(
  snapshot: Pick<JsonStreamSnapshot<unknown>, 'fields'>,
  path: string,
): boolean {
  return getFieldState(snapshot, path) === 'complete';
}
