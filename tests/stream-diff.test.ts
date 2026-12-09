import { describe, expect, it } from 'vitest';
import {
  createStreamParser,
  guardStream,
  StreamJsonParseError,
} from '../src/index.js';

describe('createStreamParser & JSON diffs', () => {
  it('emits incremental diffs, RFC 6902 patches, and one-time completedFields', () => {
    const parser = createStreamParser<{
      title: string;
      tags: string[];
    }>();

    const s1 = parser.feed('{"title": "Hel');
    expect(s1.status).toBe('streaming');
    expect(s1.data).toEqual({ title: 'Hel' });
    expect(s1.patches).toEqual([{ op: 'add', path: '', value: { title: 'Hel' } }]);
    expect(s1.completedFields).toEqual([]);

    const s2 = parser.feed('lo", "tags": ["a');
    expect(s2.data).toEqual({ title: 'Hello', tags: ['a'] });
    expect(s2.completedFields).toEqual(['title']);
    expect(s2.patches).toEqual([
      { op: 'replace', path: '/title', value: 'Hello' },
      { op: 'add', path: '/tags', value: ['a'] },
    ]);

    const s3 = parser.feed('i", "ts"]}');
    expect(s3.complete).toBe(true);
    expect(s3.status).toBe('complete');
    expect(s3.data).toEqual({ title: 'Hello', tags: ['ai', 'ts'] });
    expect(s3.completedFields).toEqual(['tags[0]', 'tags[1]', 'tags', '']);
    expect(s3.patches).toEqual([
      { op: 'replace', path: '/tags/0', value: 'ai' },
      { op: 'add', path: '/tags/1', value: 'ts' },
    ]);

    // Trailing commentary after completion does not re-trigger patches in auto mode
    const s4 = parser.feed('\n```\nDone!');
    expect(s4.complete).toBe(true);
    expect(s4.patches).toEqual([]);
    expect(s4.completedFields).toEqual([]);
  });

  it('reports StreamJsonParseError on finish() when stream ends truncated', () => {
    const parser = createStreamParser();
    parser.feed('{"name": "open');
    const finalSnap = parser.finish();

    expect(finalSnap.complete).toBe(false);
    expect(finalSnap.status).toBe('error');
    expect(finalSnap.error).toBeInstanceOf(StreamJsonParseError);
    expect(finalSnap.data).toEqual({ name: 'open' });

    const strictParser = createStreamParser({ throwOnError: true });
    strictParser.feed('{"name": "open');
    expect(() => strictParser.finish()).toThrow(StreamJsonParseError);
  });

  it('supports reset() cleanly', () => {
    const parser = createStreamParser();
    parser.feed('{"x": 1}');
    expect(parser.snapshot().complete).toBe(true);

    parser.reset();
    expect(parser.snapshot().status).toBe('idle');
    expect(parser.snapshot().hasValue).toBe(false);
    expect(parser.snapshot().rawBuffer).toBe('');
  });
});

describe('guardStream', () => {
  it('handles ReadableStream<Uint8Array> with split multi-byte UTF-8 Arabic & emoji bytes', async () => {
    const payload = JSON.stringify({
      greeting: 'مرحبا بالعالم 🚀',
      done: true,
    });
    const bytes = new TextEncoder().encode(payload);

    // Slice into arbitrary 3-byte chunks to split multi-byte UTF-8 sequences intentionally
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 3) {
          controller.enqueue(bytes.subarray(i, i + 3));
        }
        controller.close();
      },
    });

    const snapshots = [];
    for await (const snap of guardStream(stream, { emit: 'changes' })) {
      snapshots.push(snap);
    }

    const last = snapshots.at(-1)!;
    expect(last.complete).toBe(true);
    expect(last.data).toEqual({
      greeting: 'مرحبا بالعالم 🚀',
      done: true,
    });
  });

  it('respects emit: "final" and emit: "changes"', async () => {
    async function* chunks() {
      yield '   ';
      yield '{"a": ';
      yield '1, ';
      yield '"b": "ok"}';
    }

    const finalOnly = [];
    for await (const snap of guardStream(chunks(), { emit: 'final' })) {
      finalOnly.push(snap);
    }
    expect(finalOnly).toHaveLength(1);
    expect(finalOnly[0]!.data).toEqual({ a: 1, b: 'ok' });
    expect(finalOnly[0]!.complete).toBe(true);
  });
});
