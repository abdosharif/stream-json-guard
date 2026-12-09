/**
 * Structural Standard Schema v1 types (compatible with Zod, Valibot, ArkType, etc.)
 * Embedded directly so stream-json-guard maintains zero runtime dependencies.
 */
export interface StandardTypedV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardTypedV1.Props<Input, Output>;
}

export declare namespace StandardTypedV1 {
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly types?: Types<Input, Output> | undefined;
  }

  export interface Types<Input = unknown, Output = Input> {
    readonly input: Input;
    readonly output: Output;
  }

  export type InferInput<Schema extends StandardTypedV1> = NonNullable<
    Schema['~standard']['types']
  >['input'];

  export type InferOutput<Schema extends StandardTypedV1> = NonNullable<
    Schema['~standard']['types']
  >['output'];
}

export interface StandardSchemaV1<Input = unknown, Output = Input>
  extends StandardTypedV1<Input, Output> {
  readonly '~standard': StandardSchemaV1.Props<Input, Output>;
}

export declare namespace StandardSchemaV1 {
  export interface Props<Input = unknown, Output = Input>
    extends StandardTypedV1.Props<Input, Output> {
    readonly validate: (
      value: unknown,
      options?: Options | undefined,
    ) => Result<Output> | Promise<Result<Output>>;
  }

  export interface Options {
    readonly libraryOptions?: Record<string, unknown> | undefined;
  }

  export type Result<Output> = SuccessResult<Output> | FailureResult;

  export interface SuccessResult<Output> {
    readonly value: Output;
    readonly issues?: undefined;
  }

  export interface FailureResult {
    readonly issues: ReadonlyArray<Issue>;
  }

  export interface Issue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined;
  }

  export interface PathSegment {
    readonly key: PropertyKey;
  }

  export type InferInput<Schema extends StandardSchemaV1> =
    StandardTypedV1.InferInput<Schema>;

  export type InferOutput<Schema extends StandardSchemaV1> =
    StandardTypedV1.InferOutput<Schema>;
}

/** Completeness state for any tracked JSON path. */
export type FieldState = 'pending' | 'streaming' | 'complete';

/** Map of encountered canonical paths (e.g. "user.name", "items[0]") to their live state. */
export type FieldMap = Record<string, 'streaming' | 'complete'>;

/** RFC 6902-inspired JSON patch operation emitted between consecutive snapshots. */
export interface JsonPatchOp {
  op: 'add' | 'replace' | 'remove';
  /** RFC 6902 JSON Pointer path (e.g. "/items/0/title", or "" for root). */
  path: string;
  value?: unknown;
}

/** Result of Standard Schema validation. */
export type ValidationResult<TOutput = unknown> =
  | {
      ok: true;
      data: TOutput;
      vendor: string;
    }
  | {
      ok: false;
      issues: ReadonlyArray<StandardSchemaV1.Issue>;
      vendor: string;
    };

/** Configuration options for partial and streaming JSON parsing. */
export interface ParseOptions<
  TSchema extends StandardSchemaV1 | undefined = StandardSchemaV1 | undefined,
> {
  /**
   * How to locate JSON inside surrounding LLM text or markdown code fences:
   * - 'auto' (default): strips leading prose & ```json markdown fences and ignores trailing fences/prose.
   * - 'strict': expects input (after whitespace) to begin directly with JSON.
   */
  extractJson?: 'auto' | 'strict';
  /**
   * Enable lightweight LLM JSON repairs (default: true):
   * trailing commas, unescaped control chars inside strings, single-quoted strings,
   * unquoted object keys, JS line/block comments, and Python True/False/None literals.
   */
  repair?: boolean;
  /**
   * Emit partial strings as characters arrive (default: true).
   * If false, string properties are omitted until their closing quote arrives.
   */
  partialStrings?: boolean;
  /**
   * Emit valid numeric prefixes before a delimiter arrives (default: true).
   * If false, numbers are omitted until a delimiter or finish() confirms the full token.
   */
  partialNumbers?: boolean;
  /**
   * Optional Standard Schema v1 validator (Zod, Valibot, ArkType, etc.)
   * evaluated on final completion (finish() or final yield).
   */
  schema?: TSchema;
  /**
   * Optional relaxed Standard Schema v1 validator evaluated on intermediate partial snapshots.
   */
  partialSchema?: StandardSchemaV1;
  /**
   * Throw StreamJsonParseError / StreamJsonValidationError instead of capturing them in snapshot.error.
   * Default: false.
   */
  throwOnError?: boolean;
}

/** Helper to infer the output type when a Standard Schema is provided, otherwise fallback to TFallback. */
export type InferSchemaOrFallback<
  TSchema extends StandardSchemaV1 | undefined,
  TFallback = unknown,
> = TSchema extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<TSchema>
  : TFallback;

/** Snapshot representing parsed data, path completeness, diffs, and validation state. */
export interface JsonStreamSnapshot<TData = unknown> {
  /** Parsed partial or final value, or undefined before the first JSON root value begins. */
  data: TData | undefined;
  /** Whether a root JSON value has started parsing (true even for {} or []). */
  hasValue: boolean;
  /** True only when the root JSON value syntactically closed cleanly. */
  complete: boolean;
  /** Lifecycle status of the parser. */
  status: 'idle' | 'streaming' | 'complete' | 'error';
  /** Completeness state ('streaming' | 'complete') for every path encountered so far. */
  fields: FieldMap;
  /** Canonical paths that newly transitioned to 'complete' in this step. */
  completedFields: string[];
  /** Canonical paths that were added, modified, or removed in this step. */
  changedPaths: string[];
  /** RFC 6902 JSON Patch operations describing changes from the previous snapshot. */
  patches: JsonPatchOp[];
  /** Valid JSON string representation of `data` when `hasValue` is true, otherwise null. */
  repairedJson: string | null;
  /** Full accumulated raw text fed into the parser so far. */
  rawBuffer: string;
  /** Error captured during finalization or schema validation, or null. */
  error: Error | null;
  /** Standard Schema validation outcome (populated on finish() or when partialSchema is set). */
  validation?: ValidationResult<TData>;
}

/** Options specifically for `guardStream`. */
export interface GuardStreamOptions<
  TSchema extends StandardSchemaV1 | undefined = StandardSchemaV1 | undefined,
> extends ParseOptions<TSchema> {
  /**
   * - 'all' (default): yields a snapshot whenever chunks arrive (and a final validated snapshot).
   * - 'changes': yields only when parsed data, completeness states, or final status change.
   * - 'final': yields only the final completed/validated snapshot.
   */
  emit?: 'all' | 'changes' | 'final';
}
