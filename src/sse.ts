import {
  iterateDecodedText,
  resolveStreamSource,
  type AnyStreamSource,
} from './core/stream-source.js';
import { guardStream } from './stream.js';
import type {
  GuardStreamOptions,
  InferSchemaOrFallback,
  JsonStreamSnapshot,
  StandardSchemaV1,
} from './types.js';

/** Parsed Server-Sent Event frame according to the WHATWG EventSource format. */
export interface SseEvent {
  event: string;
  data: string;
  id?: string;
  retry?: number;
}

/** Supported LLM provider SSE payload formats. */
export type SseFormat =
  | 'auto'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'mistral'
  | 'cohere'
  | 'openrouter'
  | 'raw';

/** Supported stream input sources accepted by SSE helpers. */
export type SseStreamSource = AnyStreamSource;

export interface SseOptions {
  /** Provider payload format for delta text extraction (default: 'auto'). */
  format?: SseFormat;
  /** Custom delta extractor taking precedence over built-in provider formats. */
  extractText?: (event: SseEvent) => string | null | undefined;
  /** Optional AbortSignal to stop reading early. */
  signal?: AbortSignal;
}

export type SseJsonOptions<
  TSchema extends StandardSchemaV1 | undefined = StandardSchemaV1 | undefined,
> = GuardStreamOptions<TSchema> & SseOptions;

export async function* parseSseEvents(
  source: SseStreamSource,
  options?: Pick<SseOptions, 'signal'>,
): AsyncGenerator<SseEvent> {
  const stream = resolveStreamSource(source);
  let buffer = '';
  let eventName = 'message';
  let dataLines: string[] = [];
  let lastId: string | undefined;
  let retryMs: number | undefined;
  let hasFields = false;

  const flushEvent = (): SseEvent | null => {
    if (!hasFields) return null;
    const payload: SseEvent = {
      event: eventName || 'message',
      data: dataLines.join('\n'),
      ...(lastId !== undefined ? { id: lastId } : {}),
      ...(retryMs !== undefined ? { retry: retryMs } : {}),
    };
    eventName = 'message';
    dataLines = [];
    retryMs = undefined;
    hasFields = false;
    return payload;
  };

  for await (const chunk of iterateDecodedText(stream, options?.signal)) {
    buffer += chunk;

    let idx = 0;
    while (idx < buffer.length) {
      const lfIndex = buffer.indexOf('\n', idx);
      const crIndex = buffer.indexOf('\r', idx);

      if (lfIndex === -1 && crIndex === -1) {
        break;
      }

      let lineEnd: number;
      let nextIdx: number;

      if (crIndex !== -1 && (lfIndex === -1 || crIndex < lfIndex)) {
        lineEnd = crIndex;
        // Handle lone '\r' only if we know whether '\n' follows, or wait for next chunk if at buffer tail.
        if (crIndex === buffer.length - 1) {
          break;
        }
        nextIdx = buffer[crIndex + 1] === '\n' ? crIndex + 2 : crIndex + 1;
      } else {
        lineEnd = lfIndex;
        nextIdx = lfIndex + 1;
      }

      const line = buffer.slice(idx, lineEnd);
      idx = nextIdx;

      if (line === '') {
        const evt = flushEvent();
        if (evt) {
          if (evt.data.trim() === '[DONE]') {
            return;
          }
          yield evt;
        }
        continue;
      }

      if (line.startsWith(':')) {
        continue;
      }

      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) {
        value = value.slice(1);
      }

      hasFields = true;
      switch (field) {
        case 'event':
          eventName = value;
          break;
        case 'data':
          dataLines.push(value);
          break;
        case 'id':
          if (!value.includes('\0')) {
            lastId = value;
          }
          break;
        case 'retry': {
          if (/^\d+$/.test(value)) {
            retryMs = Number(value);
          }
          break;
        }
      }
    }

    buffer = buffer.slice(idx);
  }

  // Handle remaining partial trailing line if stream closed without trailing newline
  if (buffer.length > 0 && !buffer.startsWith(':')) {
    const colon = buffer.indexOf(':');
    const field = colon === -1 ? buffer : buffer.slice(0, colon);
    let value = colon === -1 ? '' : buffer.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') {
      hasFields = true;
      dataLines.push(value);
    }
  }

  const finalEvent = flushEvent();
  if (finalEvent && finalEvent.data.trim() !== '[DONE]') {
    yield finalEvent;
  }
}

/**
 * Extract incremental text or JSON arguments from a provider's SSE event.
 */
export function extractLlmDelta(
  event: SseEvent,
  format: SseFormat = 'auto',
): string | null {
  const raw = event.data;
  if (!raw || raw.trim() === '[DONE]') return null;
  if (format === 'raw') return raw;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return format === 'auto' ? raw : null;
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return typeof parsed === 'string' ? parsed : null;
  }

  const obj = parsed as Record<string, unknown>;

  const supportsResponsesApi =
    format === 'openai' || format === 'openrouter' || format === 'auto';
  if (supportsResponsesApi || format === 'mistral') {
    const choices = obj.choices;
    if (Array.isArray(choices) && choices.length > 0) {
      const first = choices[0] as Record<string, unknown> | undefined;
      const delta = first?.delta as Record<string, unknown> | undefined;
      if (typeof delta?.content === 'string' && delta.content.length > 0) {
        return delta.content;
      }
      const toolCalls = delta?.tool_calls;
      if (Array.isArray(toolCalls) && toolCalls.length > 0) {
        const fn = (toolCalls[0] as Record<string, unknown> | undefined)
          ?.function as Record<string, unknown> | undefined;
        if (typeof fn?.arguments === 'string') {
          return fn.arguments;
        }
      }
      if (delta?.content === '') return '';
    }

    // OpenAI Responses API delta events
    if (
      supportsResponsesApi &&
      (obj.type === 'response.output_text.delta' ||
        obj.type === 'response.function_call_arguments.delta') &&
      typeof obj.delta === 'string'
    ) {
      return obj.delta;
    }
  }

  if (format === 'cohere' || format === 'auto') {
    // Cohere v2 identifies the delta in the payload or the SSE event name.
    const type = obj.type ?? event.event;
    const delta = obj.delta as {
      message?: {
        content?: { text?: unknown };
        tool_calls?: { function?: { arguments?: unknown } };
      };
    } | undefined;
    if (type === 'content-delta') {
      const text = delta?.message?.content?.text;
      if (typeof text === 'string') return text;
    }
    if (type === 'tool-call-delta') {
      const args = delta?.message?.tool_calls?.function?.arguments;
      if (typeof args === 'string') return args;
    }
  }

  if (format === 'anthropic' || format === 'auto') {
    if (obj.type === 'content_block_delta') {
      const delta = obj.delta as Record<string, unknown> | undefined;
      if (typeof delta?.text === 'string') {
        return delta.text;
      }
      if (typeof delta?.partial_json === 'string') {
        return delta.partial_json;
      }
    }
  }

  if (format === 'gemini' || format === 'auto') {
    const candidates = obj.candidates;
    if (Array.isArray(candidates) && candidates.length > 0) {
      const content = (candidates[0] as Record<string, unknown> | undefined)
        ?.content as Record<string, unknown> | undefined;
      const parts = content?.parts;
      if (Array.isArray(parts) && parts.length > 0) {
        const text = (parts[0] as Record<string, unknown> | undefined)?.text;
        if (typeof text === 'string') {
          return text;
        }
      }
    }
  }

  return null;
}

/**
 * Convert an SSE stream into an async generator of extracted text tokens.
 */
export async function* streamSseTokens(
  source: SseStreamSource,
  options?: SseOptions,
): AsyncGenerator<string> {
  const format = options?.format ?? 'auto';
  for await (const event of parseSseEvents(source, { signal: options?.signal })) {
    const token = options?.extractText
      ? options.extractText(event)
      : extractLlmDelta(event, format);
    if (typeof token === 'string' && token.length > 0) {
      yield token;
    }
  }
}

/**
 * Pipe an SSE Response or stream from a supported provider or custom endpoint
 * directly into `guardStream` with live snapshots, completeness tracking, and schema validation.
 */
export async function* streamSseJson<
  TData = unknown,
  TSchema extends StandardSchemaV1 | undefined = undefined,
>(
  source: SseStreamSource,
  options?: SseJsonOptions<TSchema>,
): AsyncGenerator<
  JsonStreamSnapshot<InferSchemaOrFallback<TSchema, TData>>,
  JsonStreamSnapshot<InferSchemaOrFallback<TSchema, TData>>,
  void
> {
  const tokens = streamSseTokens(source, options);
  return yield* guardStream<TData, TSchema>(tokens, options);
}
