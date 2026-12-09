export type TextOrByteStream =
  | ReadableStream<string | Uint8Array>
  | AsyncIterable<string | Uint8Array>;

export type AnyStreamSource = Response | TextOrByteStream;

function isResponse(source: AnyStreamSource): source is Response {
  return typeof Response !== 'undefined' && source instanceof Response;
}

/** Extract a readable stream/iterable from a Response or pass through directly. */
export function resolveStreamSource(source: AnyStreamSource): TextOrByteStream {
  if (isResponse(source)) {
    if (!source.body) {
      throw new Error('Response has no readable body');
    }
    return source.body;
  }
  return source;
}

/**
 * Iterate any ReadableStream or AsyncIterable of strings or UTF-8 byte chunks,
 * decoding multi-byte sequences across chunk boundaries and always releasing reader locks.
 */
export async function* iterateDecodedText(
  source: TextOrByteStream,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: false });

  if (
    typeof (source as ReadableStream<string | Uint8Array>).getReader ===
    'function'
  ) {
    const reader = (
      source as ReadableStream<string | Uint8Array>
    ).getReader();
    try {
      while (true) {
        if (signal?.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;
        if (value === undefined) continue;
        const text =
          typeof value === 'string'
            ? value
            : decoder.decode(value, { stream: true });
        if (text) yield text;
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    for await (const value of source as AsyncIterable<string | Uint8Array>) {
      if (signal?.aborted) break;
      const text =
        typeof value === 'string'
          ? value
          : decoder.decode(value, { stream: true });
      if (text) yield text;
    }
  }

  if (!signal?.aborted) {
    const tail = decoder.decode();
    if (tail) yield tail;
  }
}
