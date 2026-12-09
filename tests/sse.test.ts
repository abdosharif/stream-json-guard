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
