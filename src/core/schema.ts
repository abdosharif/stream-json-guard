import { StreamJsonValidationError } from '../errors.js';
import type { StandardSchemaV1, ValidationResult } from '../types.js';

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as PromiseLike<T>).then === 'function'
  );
}

/** Validate a value synchronously against a Standard Schema v1 validator. */
export function validateStandardSchemaSync<TSchema extends StandardSchemaV1>(
  schema: TSchema,
  value: unknown,
): ValidationResult<StandardSchemaV1.InferOutput<TSchema>> {
  const std = schema['~standard'];
  const rawResult = std.validate(value);

  if (isPromiseLike(rawResult)) {
    throw new TypeError(
      `Async Standard Schema validator (${std.vendor}) cannot be used in synchronous parse/finish calls; use finishAsync() or guardStream() instead.`,
    );
  }

  if (rawResult.issues) {
    return {
      ok: false,
      issues: rawResult.issues,
      vendor: std.vendor,
    };
  }

  return {
    ok: true,
    data: rawResult.value,
    vendor: std.vendor,
  };
}

/** Validate a value (sync or async) against a Standard Schema v1 validator. */
export async function validateStandardSchemaAsync<
  TSchema extends StandardSchemaV1,
>(
  schema: TSchema,
  value: unknown,
): Promise<ValidationResult<StandardSchemaV1.InferOutput<TSchema>>> {
  const std = schema['~standard'];
  const rawResult = await std.validate(value);

  if (rawResult.issues) {
    return {
      ok: false,
      issues: rawResult.issues,
      vendor: std.vendor,
    };
  }

  return {
    ok: true,
    data: rawResult.value,
    vendor: std.vendor,
  };
}

/** Convert a failed ValidationResult into a StreamJsonValidationError. */
export function toValidationError(
  result: Extract<ValidationResult<unknown>, { ok: false }>,
  data: unknown,
): StreamJsonValidationError {
  return new StreamJsonValidationError(result.vendor, result.issues, data);
}
