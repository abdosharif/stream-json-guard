import { StreamJsonParseError } from '../errors.js';
import type {
  FieldMap,
  JsonPatchOp,
  JsonStreamSnapshot,
  ParseOptions,
  StandardSchemaV1,
  ValidationResult,
} from '../types.js';
import { computeSnapshotDiff } from './diff.js';
import { runPartialParse, type InternalParseResult } from './parser.js';
import {
  toValidationError,
  validateStandardSchemaAsync,
  validateStandardSchemaSync,
} from './schema.js';

export interface ResolvedParseConfig<
  TSchema extends StandardSchemaV1 | undefined,
> {
  extractJson: 'auto' | 'strict';
  repair: boolean;
  partialStrings: boolean;
  partialNumbers: boolean;
  schema: TSchema | undefined;
  partialSchema: StandardSchemaV1 | undefined;
  throwOnError: boolean;
}

export function resolveParseConfig<
  TSchema extends StandardSchemaV1 | undefined,
>(options: ParseOptions<TSchema> = {}): ResolvedParseConfig<TSchema> {
  return {
    extractJson: options.extractJson ?? 'auto',
    repair: options.repair ?? true,
    partialStrings: options.partialStrings ?? true,
    partialNumbers: options.partialNumbers ?? true,
    schema: options.schema,
    partialSchema: options.partialSchema,
    throwOnError: options.throwOnError ?? false,
  };
}

export function createIdleSnapshot<TData>(
  rawBuffer = '',
): JsonStreamSnapshot<TData> {
  return {
    data: undefined,
    hasValue: false,
    complete: false,
    status: rawBuffer.length > 0 ? 'streaming' : 'idle',
    fields: {},
    completedFields: [],
    changedPaths: [],
    patches: [],
    repairedJson: null,
    rawBuffer,
    error: null,
  };
}

export function buildSnapshotFromParsed<TData>(
  parsed: InternalParseResult,
  rawBuffer: string,
  prevSnapshot: JsonStreamSnapshot<TData> | null,
): {
  snapshot: JsonStreamSnapshot<TData>;
  patches: JsonPatchOp[];
  changedPaths: string[];
  completedFields: string[];
} {
  const prevHasValue = prevSnapshot?.hasValue ?? false;
  const prevData = prevSnapshot?.data;
  const prevFields: FieldMap = prevSnapshot?.fields ?? {};

  const diff = computeSnapshotDiff(
    prevHasValue,
    prevData,
    prevFields,
    parsed.hasValue,
    parsed.data,
    parsed.fields,
  );

  let status: JsonStreamSnapshot<TData>['status'];
  if (parsed.error) {
    status = 'error';
  } else if (parsed.complete) {
    status = 'complete';
  } else if (rawBuffer.length > 0 || parsed.hasValue) {
    status = 'streaming';
  } else {
    status = 'idle';
  }

  const snapshot: JsonStreamSnapshot<TData> = {
    data: parsed.data as TData | undefined,
    hasValue: parsed.hasValue,
    complete: parsed.complete,
    status,
    fields: parsed.fields,
    completedFields: diff.completedFields,
    changedPaths: diff.changedPaths,
    patches: diff.patches,
    repairedJson: parsed.repairedJson,
    rawBuffer,
    error: parsed.error,
  };

  return {
    snapshot,
    patches: diff.patches,
    changedPaths: diff.changedPaths,
    completedFields: diff.completedFields,
  };
}

export function applySyncValidation<TData>(
  snapshot: JsonStreamSnapshot<TData>,
  config: ResolvedParseConfig<StandardSchemaV1 | undefined>,
  allowAsyncSkip: boolean,
): JsonStreamSnapshot<TData> {
  if (snapshot.error) {
    if (config.throwOnError) {
      throw snapshot.error;
    }
    return snapshot;
  }

  const targetSchema = snapshot.complete
    ? config.schema
    : snapshot.hasValue
      ? config.partialSchema
      : undefined;

  if (!targetSchema) {
    return snapshot;
  }

  let validation: ValidationResult<TData>;
  try {
    validation = validateStandardSchemaSync(
      targetSchema,
      snapshot.data,
    ) as ValidationResult<TData>;
  } catch (err) {
    if (allowAsyncSkip && err instanceof TypeError) {
      // Async Standard Schema encountered in feed(); defer cleanly to finishAsync().
      return snapshot;
    }
    throw err;
  }

  if (!validation.ok) {
    const validationErr = toValidationError(validation, snapshot.data);
    const next: JsonStreamSnapshot<TData> = {
      ...snapshot,
      status: 'error',
      error: validationErr,
      validation,
    };
    if (config.throwOnError) {
      throw validationErr;
    }
    return next;
  }

  return {
    ...snapshot,
    data: validation.data,
    validation,
  };
}

export async function applyAsyncValidation<TData>(
  snapshot: JsonStreamSnapshot<TData>,
  config: ResolvedParseConfig<StandardSchemaV1 | undefined>,
): Promise<JsonStreamSnapshot<TData>> {
  if (snapshot.error) {
    if (config.throwOnError) {
      throw snapshot.error;
    }
    return snapshot;
  }

  if (!snapshot.complete || !config.schema) {
    return snapshot;
  }

  const validation = (await validateStandardSchemaAsync(
    config.schema,
    snapshot.data,
  )) as ValidationResult<TData>;

  if (!validation.ok) {
    const validationErr = toValidationError(validation, snapshot.data);
    const next: JsonStreamSnapshot<TData> = {
      ...snapshot,
      status: 'error',
      error: validationErr,
      validation,
    };
    if (config.throwOnError) {
      throw validationErr;
    }
    return next;
  }

  return {
    ...snapshot,
    data: validation.data,
    validation,
  };
}

export function parseOnce<TSchema extends StandardSchemaV1 | undefined>(
  input: string,
  config: ResolvedParseConfig<TSchema>,
  isFinished: boolean,
): InternalParseResult {
  return runPartialParse(input, {
    extractJson: config.extractJson,
    repair: config.repair,
    partialStrings: config.partialStrings,
    partialNumbers: config.partialNumbers,
    isFinished,
  });
}

export function ensureParseError(
  err: StreamJsonParseError | Error | null,
): Error | null {
  return err;
}
