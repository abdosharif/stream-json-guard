// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { useStreamingJson } from '../src/react.js';

describe('useStreamingJson React hook', () => {
  it('updates live state, fires onFieldComplete once per field, and validates on finish', async () => {
    const schema = z.object({
      title: z.string(),
      score: z.number(),
    });

    const onFieldComplete = vi.fn();
    const onComplete = vi.fn();

    const { result } = renderHook(() =>
      useStreamingJson({
        schema,
        onFieldComplete,
        onComplete,
      }),
    );

    expect(result.current.status).toBe('idle');
    expect(result.current.getFieldState('title')).toBe('pending');

    act(() => {
      result.current.feed('{"title": "Hel');
    });

    expect(result.current.isStreaming).toBe(true);
    expect(result.current.data).toEqual({ title: 'Hel' });
    expect(result.current.isFieldComplete('title')).toBe(false);
    expect(onFieldComplete).not.toHaveBeenCalled();

    act(() => {
      result.current.feed('lo", "score": 99}');
    });

    expect(result.current.complete).toBe(true);
    expect(result.current.isFieldComplete('title')).toBe(true);
    expect(result.current.isFieldComplete('score')).toBe(true);
    expect(onFieldComplete).toHaveBeenCalledWith('title', expect.anything());
    expect(onFieldComplete).toHaveBeenCalledWith('score', expect.anything());
    expect(onFieldComplete).toHaveBeenCalledWith('', expect.anything());

    await act(async () => {
      await result.current.finish();
    });

    expect(result.current.validation?.ok).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.reset();
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.data).toBeUndefined();
  });

  it('consumes an SSE Response stream end-to-end', async () => {
    const schema = z.object({ answer: z.string() });
    const ssePayload = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: '{"answer": "مرح' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'با"}' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ].join('');

    const response = new Response(ssePayload, {
      headers: { 'Content-Type': 'text/event-stream' },
    });

    const { result } = renderHook(() => useStreamingJson({ schema }));

    await act(async () => {
      await result.current.consume(response);
    });

    expect(result.current.complete).toBe(true);
    expect(result.current.data).toEqual({ answer: 'مرحبا' });
    expect(result.current.validation?.ok).toBe(true);
  });
});
