import { describe, expect, it } from 'vitest';
import {
  getFieldState,
  isFieldComplete,
  parsePartialJson,
  StreamJsonParseError,
} from '../src/index.js';

describe('parsePartialJson - core parsing & path completeness', () => {
  it('handles empty and whitespace-only inputs cleanly', () => {
    const empty = parsePartialJson('');
    expect(empty.hasValue).toBe(false);
    expect(empty.data).toBeUndefined();
    expect(empty.complete).toBe(false);
    expect(empty.status).toBe('idle');
    expect(empty.error).toBeNull();

    const ws = parsePartialJson('   \n\t ');
    expect(ws.hasValue).toBe(false);
    expect(ws.status).toBe('streaming');
  });

  it('tracks per-field completeness across nested objects and arrays', () => {
    const snap = parsePartialJson(
      '{"title": "Stream Guard", "count": 42, "items": [{"name": "alpha"}, {"name": "be',
    );

    expect(snap.hasValue).toBe(true);
    expect(snap.complete).toBe(false);
    expect(snap.status).toBe('streaming');
    expect(snap.data).toEqual({
      title: 'Stream Guard',
      count: 42,
      items: [{ name: 'alpha' }, { name: 'be' }],
    });

    expect(isFieldComplete(snap, 'title')).toBe(true);
    expect(isFieldComplete(snap, 'count')).toBe(true);
    expect(isFieldComplete(snap, 'items[0]')).toBe(true);
    expect(isFieldComplete(snap, 'items[0].name')).toBe(true);
    expect(isFieldComplete(snap, '/items/0/name')).toBe(true);

    expect(getFieldState(snap, 'items')).toBe('streaming');
    expect(getFieldState(snap, 'items[1]')).toBe('streaming');
    expect(getFieldState(snap, 'items[1].name')).toBe('streaming');
    expect(getFieldState(snap, 'summary')).toBe('pending');
    expect(getFieldState(snap, '')).toBe('streaming');
  });

  it('keeps trailing number without delimiter in streaming state and trims truncated numeric suffixes', () => {
    const numStreaming = parsePartialJson('{"price": 19');
    expect(numStreaming.data).toEqual({ price: 19 });
    expect(getFieldState(numStreaming, 'price')).toBe('streaming');

    const decimalDot = parsePartialJson('{"price": 19.');
    expect(decimalDot.data).toEqual({ price: 19 });
    expect(getFieldState(decimalDot, 'price')).toBe('streaming');

    const expHalf = parsePartialJson('{"price": 1e-');
    expect(expHalf.data).toEqual({ price: 1 });
    expect(getFieldState(expHalf, 'price')).toBe('streaming');

    const minusOnly = parsePartialJson('{"price": -');
    expect(minusOnly.data).toEqual({});
    expect(getFieldState(minusOnly, 'price')).toBe('pending');

    const delimited = parsePartialJson('{"price": 19,');
    expect(delimited.data).toEqual({ price: 19 });
    expect(getFieldState(delimited, 'price')).toBe('complete');
  });

  it('prevents partial escapes and incomplete keys from flickering into output', () => {
    const backslashTail = parsePartialJson('{"msg": "hello \\');
    expect(backslashTail.data).toEqual({ msg: 'hello ' });
    expect(getFieldState(backslashTail, 'msg')).toBe('streaming');

    const unicodeHalf = parsePartialJson('{"msg": "hi \\u06');
    expect(unicodeHalf.data).toEqual({ msg: 'hi ' });

    const unicodeDone = parsePartialJson('{"msg": "hi \\u0645"');
    expect(unicodeDone.data).toEqual({ msg: 'hi م' });
    expect(getFieldState(unicodeDone, 'msg')).toBe('complete');

    const halfKey = parsePartialJson('{"title": "ok", "sec');
    expect(halfKey.data).toEqual({ title: 'ok' });

    const keyNoValue = parsePartialJson('{"title": "ok", "summary":');
    expect(keyNoValue.data).toEqual({ title: 'ok' });
    expect(getFieldState(keyNoValue, 'summary')).toBe('pending');
  });

  it('supports partialStrings: false and partialNumbers: false', () => {
    const strHidden = parsePartialJson('{"a": "hel', { partialStrings: false });
    expect(strHidden.data).toEqual({});

    const strShown = parsePartialJson('{"a": "hello"', { partialStrings: false });
    expect(strShown.data).toEqual({ a: 'hello' });

    const numHidden = parsePartialJson('{"n": 12', { partialNumbers: false });
    expect(numHidden.data).toEqual({});

    const numShown = parsePartialJson('{"n": 12}', { partialNumbers: false });
    expect(numShown.data).toEqual({ n: 12 });
    expect(numShown.complete).toBe(true);
  });

  it('handles partial booleans/null cleanly and completes them when full keyword arrives', () => {
    const partial = parsePartialJson('{"ok": tr');
    expect(partial.data).toEqual({});

    const full = parsePartialJson('{"ok": true, "meta": nul');
    expect(full.data).toEqual({ ok: true });
    expect(getFieldState(full, 'ok')).toBe('complete');
  });
});

describe('parsePartialJson - LLM extraction & repair mode', () => {
  it('waits cleanly during incomplete markdown code fence header', () => {
    const step1 = parsePartialJson('```j');
    expect(step1.hasValue).toBe(false);
    expect(step1.error).toBeNull();
    expect(step1.status).toBe('streaming');
  });

  it('extracts JSON wrapped in prose and markdown code fences', () => {
    const wrapped = parsePartialJson(
      'Here is your structured output:\n```json\n{"city": "القاهرة", "score": 9.5}\n```\nLet me know if you need anything else!',
    );

    expect(wrapped.complete).toBe(true);
    expect(wrapped.status).toBe('complete');
    expect(wrapped.data).toEqual({ city: 'القاهرة', score: 9.5 });
    expect(wrapped.error).toBeNull();
  });

  it('extracts JSON after prose starting with literal prefix letters like "for example:"', () => {
    const prose = parsePartialJson('for example: {"status": "ready"}');
    expect(prose.complete).toBe(true);
    expect(prose.data).toEqual({ status: 'ready' });
  });

  it('repairs trailing commas, comments, unquoted keys, single quotes, Python literals, and raw newlines', () => {
    const messy = `{
      // user info
      name: 'أحمد',
      /* status flags */
      active: True,
      deleted: False,
      notes: None,
      bio: "line1
line2",
      tags: ['ts', 'ai',],
    }`;

    const snap = parsePartialJson(messy);
    expect(snap.complete).toBe(true);
    expect(snap.error).toBeNull();
    expect(snap.data).toEqual({
      name: 'أحمد',
      active: true,
      deleted: false,
      notes: null,
      bio: 'line1\nline2',
      tags: ['ts', 'ai'],
    });
  });

  it('enforces strict mode and repair: false when configured', () => {
    const trailing = parsePartialJson('{"a": 1} extra', { extractJson: 'strict' });
    expect(trailing.status).toBe('error');
    expect(trailing.error).toBeInstanceOf(StreamJsonParseError);

    const trailingComma = parsePartialJson('{"a": 1,}', { repair: false });
    expect(trailingComma.status).toBe('error');
    expect(trailingComma.complete).toBe(false);

    expect(() =>
      parsePartialJson('{"a": @}', { throwOnError: true }),
    ).toThrow(StreamJsonParseError);
  });
});
