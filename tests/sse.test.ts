import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  extractLlmDelta,
  parseSseEvents,
  streamSseJson,
  type SseEvent,
} from '../src/sse.js';

function sseResponse(lines: string[], chunkSize = 7): Response {
  const payload = lines.join('');
  const bytes = new TextEncoder().encode(payload);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) {
        controller.enqueue(bytes.subarray(i, i + chunkSize));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('SSE parser & LLM provider adapters', () => {
  it('parses SSE events with CRLF, comments, multi-line data, id, retry, and [DONE]', async () => {
    const res = sseResponse([
      ': keep-alive\r\n',
      'id: evt-1\r\n',
      'retry: 2000\r\n',
      'event: message\r\n',
      'data: line1\r\n',
      'data: line2\r\n\r\n',
      'data: [DONE]\r\n\r\n',
      'data: should-not-emit\r\n\r\n',
    ]);

    const events: SseEvent[] = [];
    for await (const evt of parseSseEvents(res)) {
      events.push(evt);
    }

    expect(events).toEqual([
      {
        event: 'message',
        data: 'line1\nline2',
        id: 'evt-1',
        retry: 2000,
      },
    ]);
  });

  it('streams OpenAI Chat & Tool-Call SSE responses into typed validated JSON', async () => {
    const schema = z.object({
      city: z.string(),
      tempC: z.number(),
    });

    const res = sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: '```json\n{"city": "الري' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'اض", "tempC": 2' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: '4}\n```' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ], 11);

    const snaps = [];
    for await (const snap of streamSseJson(res, { schema, emit: 'changes' })) {
      snaps.push(snap);
    }

    const last = snaps.at(-1)!;
    expect(last.complete).toBe(true);
    expect(last.validation?.ok).toBe(true);
    expect(last.data).toEqual({ city: 'الرياض', tempC: 24 });
  });

  it('reads Mistral chat deltas and skips non-content frames', () => {
    const chunk = { event: 'message', data: JSON.stringify({ choices: [{ delta: { content: '{"ok":' } }] }) };
    expect(extractLlmDelta(chunk, 'mistral')).toBe('{"ok":');
    expect(extractLlmDelta(chunk)).toBe('{"ok":');
    expect(extractLlmDelta({ event: 'message', data: '{"choices":[]}' }, 'mistral')).toBeNull();
    expect(extractLlmDelta({ event: 'message', data: '[DONE]' }, 'mistral')).toBeNull();
  });

  it('reads Cohere v2 content and tool arguments without emitting lifecycle events', () => {
    const content = {
      event: 'content-delta',
      data: JSON.stringify({ type: 'content-delta', delta: { message: { content: { text: 'true}' } } } }),
    };
    const tool = {
      event: 'tool-call-delta',
      data: JSON.stringify({ delta: { message: { tool_calls: { function: { arguments: '{"ok":' } } } } }),
    };
    for (const format of ['cohere', 'auto'] as const) {
      expect(extractLlmDelta(content, format)).toBe('true}');
      expect(extractLlmDelta(tool, format)).toBe('{"ok":');
      expect(extractLlmDelta({ event: 'message-end', data: '{}' }, format)).toBeNull();
      expect(extractLlmDelta({ event: 'content-delta', data: '{"delta":null}' }, format)).toBeNull();
    }
    expect(extractLlmDelta(content, 'openai')).toBeNull();
  });

  it('keeps OpenRouter tool arguments when the content delta is empty', () => {
    const chunk = {
      event: 'message',
      data: JSON.stringify({
        choices: [{ delta: { content: '', tool_calls: [{ function: { arguments: '{"a":1}' } }] } }],
      }),
    };
    expect(extractLlmDelta(chunk, 'openrouter')).toBe('{"a":1}');
    expect(extractLlmDelta(chunk)).toBe('{"a":1}');
    const response = { type: 'response.function_call_arguments.delta', delta: 'true}' };
    expect(extractLlmDelta({ event: 'message', data: JSON.stringify(response) }, 'openrouter')).toBe('true}');
  });

  it('assembles split Cohere tool argument deltas into one JSON value', async () => {
    const lines = ['{"city":"', '東京', '"}'].map((argumentsChunk) => {
      const message = { tool_calls: { function: { arguments: argumentsChunk } } };
      return `data: ${JSON.stringify({ type: 'tool-call-delta', delta: { message } })}\n\n`;
    });
    const snaps = [];
    for await (const snap of streamSseJson(sseResponse(lines, 2), { format: 'cohere' })) {
      snaps.push(snap);
    }
    expect(snaps.at(-1)).toMatchObject({ complete: true, data: { city: '東京' } });
  });

  it('extracts Anthropic content_block_delta (text & partial_json) and Gemini parts', () => {
    const anthropicText = extractLlmDelta(
      {
        event: 'content_block_delta',
        data: JSON.stringify({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: '{"ok":' },
        }),
      },
      'anthropic',
    );
    expect(anthropicText).toBe('{"ok":');

    const anthropicToolJson = extractLlmDelta(
      {
        event: 'content_block_delta',
        data: JSON.stringify({
          type: 'content_block_delta',
          delta: { type: 'input_json_delta', partial_json: 'true}' },
        }),
      },
      'auto',
    );
    expect(anthropicToolJson).toBe('true}');

    const geminiText = extractLlmDelta(
      {
        event: 'message',
        data: JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"score": 10}' }] } }],
        }),
      },
      'gemini',
    );
    expect(geminiText).toBe('{"score": 10}');

    const openaiTool = extractLlmDelta(
      {
        event: 'message',
        data: JSON.stringify({
          choices: [{ delta: { tool_calls: [{ function: { arguments: '{"a":1}' } }] } }],
        }),
      },
      'openai',
    );
    expect(openaiTool).toBe('{"a":1}');
  });
});
