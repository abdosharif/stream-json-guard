import type { StandardSchemaV1 } from './types.js';

/** Error thrown when a JSON stream finishes incomplete or syntactically invalid. */
export class StreamJsonParseError extends Error {
  public readonly rawBuffer: string;
  public readonly position: number;

  constructor(message: string, rawBuffer = '', position = 0) {
    super(message);
    this.name = 'StreamJsonParseError';
    this.rawBuffer = rawBuffer;
    this.position = position;
  }
}

/** Error thrown when Standard Schema validation fails on parsed output. */
export class StreamJsonValidationError extends Error {
  public readonly vendor: string;
  public readonly issues: ReadonlyArray<StandardSchemaV1.Issue>;
  public readonly data: unknown;

  constructor(
    vendor: string,
    issues: ReadonlyArray<StandardSchemaV1.Issue>,
    data: unknown,
  ) {
    const summary = issues
      .slice(0, 3)
      .map((issue) => {
        const pathStr = formatIssuePath(issue.path);
        return pathStr ? `${pathStr}: ${issue.message}` : issue.message;
      })
      .join('; ');

    super(
      summary
        ? `Schema validation failed (${vendor}): ${summary}`
        : `Schema validation failed (${vendor})`,
    );
    this.name = 'StreamJsonValidationError';
    this.vendor = vendor;
    this.issues = issues;
    this.data = data;
  }
}

function formatIssuePath(
  path?: ReadonlyArray<PropertyKey | StandardSchemaV1.PathSegment>,
): string {
  if (!path || path.length === 0) return '';
  return path
    .map((segment) => {
      const key =
        typeof segment === 'object' && segment !== null && 'key' in segment
          ? segment.key
          : segment;
      return String(key);
    })
    .join('.');
}
