import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createStreamingJsonStore } from '../src/svelte.js';

describe('createStreamingJsonStore', () => {
  it('synchronously replays the latest snapshot and unsubscribes each listener independently', async () => {
    const store = createStreamingJsonStore<{ title: string }>();
    const first = vi.fn();
    const stop = store.subscribe(first);
    expect(first).toHaveBeenCalledWith(expect.objectContaining({ status: 'idle' }));

    const partial = store.feed('{"title":"Hel');
    expect(first).toHaveBeenLastCalledWith(partial);
    expect(partial.fields.title).toBe('streaming');
    const second = vi.fn();
    const unsubscribe = store.subscribe(second);
    expect(second).toHaveBeenCalledWith(partial);
    stop();

    store.feed('lo"}');
    const final = await store.finish();
    expect(final.data?.title).toBe('Hello');
    expect(second).toHaveBeenLastCalledWith(final);
    expect(first).toHaveBeenCalledTimes(2);
    unsubscribe();
    store.reset();
    expect(second).toHaveBeenCalledTimes(3);
  });

  it('streams SSE tokens and validates the final snapshot', async () => {
    const store = createStreamingJsonStore({ schema: z.object({ answer: z.string() }) });
    const values: string[] = [];
    store.subscribe(({ data }) => {
      if (data) values.push(data.answer);
    });
    const response = new Response('data: {"answer":"Hel\n\ndata: lo"}\n\ndata: [DONE]\n\n');
    const result = await store.consume(response, { format: 'raw' });
    expect(values).toContain('Hel');
    expect(values.at(-1)).toBe('Hello');
    expect(result.validation?.ok).toBe(true);
    expect(result.status).toBe('complete');
  });

  it('exposes parser errors, resets the buffer, and accepts a non-SSE response', async () => {
    const store = createStreamingJsonStore({ extractJson: 'strict' });
    const listener = vi.fn();
    store.subscribe(listener);
    store.feed('{"a":1} extra');
    const failed = await store.finish();
    expect(failed.status).toBe('error');
    expect(listener).toHaveBeenLastCalledWith(failed);
    store.reset();
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'idle', rawBuffer: '', error: null,
    }));
    const result = await store.consume(new Response('{"ok":true}'), { sse: false });
    expect(result.data).toEqual({ ok: true });
  });

  it('notifies subscribers and rejects when reading the source fails', async () => {
    const store = createStreamingJsonStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const error = new Error('read failed');
    const source = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(error); },
    });
    await expect(store.consume(source)).rejects.toBe(error);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'error', error }));
    expect(source.locked).toBe(false);
  });

  it('does not publish stale chunks or a final snapshot after a reset', async () => {
    const store = createStreamingJsonStore();
    const states: string[] = [];
    store.subscribe(({ status }) => {
      states.push(status);
      if (status === 'streaming') store.reset();
    });
    await store.consume(new Response('data: {"n":\n\ndata: 1}\n\n'), { format: 'raw' });
    expect(states).toEqual(['idle', 'idle', 'streaming', 'idle']);
    expect(store.feed('{"n":2}').data).toEqual({ n: 2 });
  });
});
