import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createStreamParser,
  guardStream,
  parsePartialJson,
  StreamJsonValidationError,
  type StandardSchemaV1,
} from '../src/index.js';

describe('Standard Schema v1 integration (Zod & custom sync/async)', () => {
  const UserSchema = z.object({
    name: z.string().min(2),
    age: z.number().int().positive(),
    role: z.enum(['admin', 'member']).default('member'),
  });

  const PartialUserSchema = UserSchema.partial();

  it('validates complete JSON with Zod and infers transformed defaults', () => {
    const snap = parsePartialJson('{"name": "Sara", "age": 28}', {
      schema: UserSchema,
    });

    expect(snap.complete).toBe(true);
    expect(snap.status).toBe('complete');
    expect(snap.error).toBeNull();
    expect(snap.validation).toEqual({
      ok: true,
      vendor: 'zod',
      data: { name: 'Sara', age: 28, role: 'member' },
    });
    expect(snap.data).toEqual({ name: 'Sara', age: 28, role: 'member' });
  });

  it('evaluates partialSchema during streaming and full schema on completion', () => {
    const parser = createStreamParser({
      schema: UserSchema,
      partialSchema: PartialUserSchema,
    });

    const mid = parser.feed('{"name": "Sara"');
    expect(mid.complete).toBe(false);
    expect(mid.validation?.ok).toBe(true);
    expect(mid.error).toBeNull();

    const end = parser.feed(', "age": 28}');
    expect(end.complete).toBe(true);
    expect(end.validation?.ok).toBe(true);
    expect(end.data).toEqual({ name: 'Sara', age: 28, role: 'member' });
  });

  it('captures StreamJsonValidationError cleanly when schema fails', () => {
    const snap = parsePartialJson('{"name": "A", "age": -5}', {
      schema: UserSchema,
    });

    expect(snap.status).toBe('error');
    expect(snap.error).toBeInstanceOf(StreamJsonValidationError);
    expect(snap.validation?.ok).toBe(false);
    if (snap.validation && !snap.validation.ok) {
      expect(snap.validation.issues.length).toBeGreaterThanOrEqual(2);
    }

    expect(() =>
      parsePartialJson('{"name": "A", "age": -5}', {
        schema: UserSchema,
        throwOnError: true,
      }),
    ).toThrow(StreamJsonValidationError);
  });

  it('supports async Standard Schema v1 validators via finishAsync() and guardStream()', async () => {
    const asyncSchema: StandardSchemaV1<unknown, { slug: string }> = {
      '~standard': {
        version: 1,
        vendor: 'custom-async',
        validate: async (value) => {
          await Promise.resolve();
          const obj = value as { slug?: unknown };
          if (typeof obj?.slug === 'string' && obj.slug.length >= 3) {
            return { value: { slug: obj.slug.toLowerCase() } };
          }
          return {
            issues: [{ message: 'slug must be at least 3 chars', path: ['slug'] }],
          };
        },
      },
    };

    // Sync finish() rejects async validator cleanly
    const syncParser = createStreamParser({ schema: asyncSchema });
    syncParser.feed('{"slug": "MY-APP"}');
    expect(() => syncParser.finish()).toThrow(TypeError);

    // Async finishAsync() awaits validator and normalizes data
    const asyncParser = createStreamParser({ schema: asyncSchema });
    asyncParser.feed('{"slug": "MY-APP"}');
    const done = await asyncParser.finishAsync();
    expect(done.status).toBe('complete');
    expect(done.data).toEqual({ slug: 'my-app' });
    expect(done.validation).toEqual({
      ok: true,
      vendor: 'custom-async',
      data: { slug: 'my-app' },
    });

    async function* gen() {
      yield '{"slug": "ab"}';
    }
    const results = [];
    for await (const item of guardStream(gen(), { schema: asyncSchema })) {
      results.push(item);
    }
    const finalItem = results.at(-1)!;
    expect(finalItem.status).toBe('error');
    expect(finalItem.error).toBeInstanceOf(StreamJsonValidationError);
  });
});
