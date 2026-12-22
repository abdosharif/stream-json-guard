# stream-json-guard

[![npm version](https://img.shields.io/npm/v/stream-json-guard.svg)](https://www.npmjs.com/package/stream-json-guard)
[![CI](https://github.com/abdosharif/stream-json-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/abdosharif/stream-json-guard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)

**Zero-dependency incremental streaming JSON parser** with **per-field completeness tracking**, **RFC 6902 JSON diffs**, **LLM SSE adapters**, **React hook**, **Svelte store**, and **Standard Schema** (`Zod`, `Valibot`, `ArkType`) support.

Works identically in **Node.js, Deno, Bun, Cloudflare Workers, Vercel Edge, and Browsers**.

---

## Why `stream-json-guard`?

Most partial JSON parsers only fix syntax so you can call `JSON.parse()` mid-stream. In real AI UIs, that leaves three unsolved problems:

1. **You don't know which fields are still streaming vs finished** (`"price": 1` could become `199`, and `"summary": "He"` is still typing).
2. **You get raw full objects on every token** without knowing *what changed* (`patches`, `changedPaths`, `completedFields`).
3. **You still have to wire SSE parsing, markdown fence stripping, LLM quirks, and schema validation yourself.**

`stream-json-guard` solves all of them in **one zero-dependency TypeScript library**.

---

## Feature Comparison

| Capability | `partial-json` | `best-effort-json-parser` | `stream-json-guard` |
| --- | :---: | :---: | :---: |
| Partial JSON parsing | Yes | Yes | Yes |
| Markdown fence & prose stripping | No | Partial | Yes (`auto` / `strict`) |
| Per-field completeness (`pending` / `streaming` / `complete`) | No | No | **Yes** |
| One-time `completedFields` events | No | No | **Yes** |
| RFC 6902 `patches` & `changedPaths` | No | No | **Yes** |
| Standard Schema (`Zod` / `Valibot` / `ArkType`) | No | No | **Yes** |
| OpenAI / Anthropic / Gemini SSE subpath | No | No | **Yes** (`./sse`) |
| React hook with auto-abort | No | No | **Yes** (`./react`) |
| Svelte readable store | No | No | **Yes** (`./svelte`) |
| Zero runtime dependencies | Yes | Yes | **Yes** |

---

## Installation

```bash
npm install stream-json-guard
```

---

## Quick Start

### 1. Async Stream Guard with Zod (Standard Schema)

```ts
import { z } from 'zod';
import { guardStream, isFieldComplete } from 'stream-json-guard';

const ReportSchema = z.object({
  title: z.string(),
  score: z.number(),
  highlights: z.array(z.string()),
});

for await (const snap of guardStream(llmTokenStream, {
  schema: ReportSchema,
  emit: 'changes',
})) {
  console.log('Partial data:', snap.data);
  console.log('Title finished?', isFieldComplete(snap, 'title'));
  console.log('Newly completed this chunk:', snap.completedFields);
  console.log('JSON Patches:', snap.patches);

  if (snap.complete && snap.validation?.ok) {
    console.log('Validated output:', snap.validation.data);
  }
}
```

### 2. Stateful Incremental Parser

```ts
import { createStreamParser, getFieldState } from 'stream-json-guard';

const parser = createStreamParser<{ title: string; count: number }>();

const s1 = parser.feed('{"title": "Hel');
// s1.data -> { title: 'Hel' }
// getFieldState(s1, 'title') -> 'streaming'
// getFieldState(s1, 'count') -> 'pending'

const s2 = parser.feed('lo", "count": 42}');
// s2.data -> { title: 'Hello', count: 42 }
// s2.completedFields -> ['title', 'count', '']
// s2.complete -> true

const finalSnap = parser.finish();
```

### 3. Single-Shot Partial Parsing

```ts
import { parsePartialJson } from 'stream-json-guard';

const snap = parsePartialJson('Sure! ```json\n{"name": "Sara", "tags": ["ai"');
// snap.data -> { name: 'Sara', tags: ['ai'] }
// snap.fields -> { '': 'streaming', name: 'complete', tags: 'streaming', 'tags[0]': 'streaming' }
```

### 4. Streaming directly from OpenAI / Anthropic / Gemini SSE (`stream-json-guard/sse`)

```ts
import { z } from 'zod';
import { streamSseJson } from 'stream-json-guard/sse';

const res = await fetch('/api/generate', { method: 'POST' });

const WeatherSchema = z.object({
  city: z.string(),
  tempC: z.number(),
});

for await (const snap of streamSseJson(res, {
  schema: WeatherSchema,
  format: 'auto', // supports 'openai' | 'anthropic' | 'gemini' | 'raw' | 'auto'
  emit: 'changes',
})) {
  console.log(snap.data, snap.fields);
}
```

### 5. React Hook (`stream-json-guard/react`)

```tsx
import { z } from 'zod';
import { useStreamingJson } from 'stream-json-guard/react';

const ArticleSchema = z.object({
  title: z.string(),
  summary: z.string(),
});

export function ArticleStream() {
  const {
    data,
    isStreaming,
    complete,
    error,
    consume,
    isFieldComplete,
  } = useStreamingJson({
    schema: ArticleSchema,
    onFieldComplete: (path) => console.log('Finished streaming:', path),
  });

  async function handleGenerate() {
    const res = await fetch('/api/article-sse');
    await consume(res);
  }

  return (
    <div>
      <button onClick={handleGenerate} disabled={isStreaming}>
        Generate
      </button>
      <h2>
        {data?.title} {isFieldComplete('title') ? '✓' : '...'}
      </h2>
      <p>{data?.summary}</p>
      {complete && <span>Done!</span>}
      {error && <pre>{error.message}</pre>}
    </div>
  );
}
```

### 6. Svelte 5 Store (`stream-json-guard/svelte`)

```svelte
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { createStreamingJsonStore } from 'stream-json-guard/svelte';

  const article = createStreamingJsonStore<{ title: string }>();
  onDestroy(article.abort);

  async function demo() {
    const response = new Response('data: {"title":"Hel\n\ndata: lo"}\n\ndata: [DONE]\n\n');
    await article.consume(response, { format: 'raw' });
  }
</script>

<button onclick={demo}>Stream a title</button>
<h2>{$article.data?.title ?? 'Waiting'}</h2>
{#if $article.error}<p>{$article.error.message}</p>{/if}
```

`$article` is the latest parser snapshot. Each `consume` starts fresh and reads SSE
by default; pass `{ sse: false }` for plain JSON chunks. For manual input, call
`article.feed(chunk)` and then `await article.finish()` to finalize validation.

---

## Try the Local Demo

Run the included token-by-token streaming demo after building:

```bash
npm run build
node examples/live-demo.mjs
```

Also see [examples/nextjs-route-handler.ts](./examples/nextjs-route-handler.ts) for an Edge/Next.js App Router SSE + `streamSseJson` integration example.

---

## API Summary

### `stream-json-guard`
- `parsePartialJson(input, options?)` — single-shot synchronous partial parser.
- `createStreamParser(options?)` — returns `{ feed, finish, finishAsync, snapshot, reset }`.
- `guardStream(source, options?)` — async generator consuming `AsyncIterable<string | Uint8Array>` or `ReadableStream<string | Uint8Array>`.
- `getFieldState(snapshot, path)` — returns `'pending' | 'streaming' | 'complete'` (accepts `"items[0].name"` or `"/items/0/name"`).
- `isFieldComplete(snapshot, path)` — boolean shorthand for `getFieldState(...) === 'complete'`.
- `computeSnapshotDiff(...)`, `normalizeFieldPath(path)`, `validateStandardSchemaSync(...)`, `validateStandardSchemaAsync(...)`.
- Error classes: `StreamJsonParseError`, `StreamJsonValidationError`.

### `stream-json-guard/sse`
- `parseSseEvents(source, options?)` — WHATWG-compliant SSE parser over `Response`, `ReadableStream`, or `AsyncIterable`.
- `extractLlmDelta(event, format?)` — extracts text/tool-call deltas from OpenAI, Anthropic, Gemini, or raw payloads.
- `streamSseTokens(source, options?)` — async generator of token strings.
- `streamSseJson(source, options?)` — pipes SSE tokens straight through `guardStream`.

### `stream-json-guard/react`
- `useStreamingJson(options?)` — React >=18 hook managing parser state, diffs, completeness checks, callbacks, and stream abortion.

### `stream-json-guard/svelte`
- `createStreamingJsonStore(options?)` — readable store accepting `ParseOptions`. `subscribe(run)` immediately calls `run` and returns an unsubscribe function. `abort()` stops stream updates; `reset()` also clears the buffer and publishes an idle snapshot.

---

## Options (`ParseOptions`)

| Option | Default | Description |
| --- | --- | --- |
| `extractJson` | `'auto'` | `'auto'` strips surrounding prose and markdown fences; `'strict'` requires raw JSON. |
| `repair` | `true` | Tolerates trailing commas, comments, single quotes, unquoted keys, `True`/`False`/`None`, and unescaped control chars in strings. |
| `partialStrings` | `true` | Emits string fields while still open; set `false` to hold string fields until closed. |
| `partialNumbers` | `true` | Emits valid numeric prefixes before delimiters arrive; set `false` to wait for delimiter/finish. |
| `schema` | `undefined` | Final Standard Schema v1 validator (`Zod`, `Valibot`, `ArkType`, etc.). |
| `partialSchema` | `undefined` | Optional relaxed Standard Schema v1 validator run on intermediate snapshots. |
| `throwOnError` | `false` | Throws `StreamJsonParseError` / `StreamJsonValidationError` instead of storing in `snapshot.error`. |

---

## Roadmap & Contributing

Contributions are welcome! Check the open `good first issue` list or [CONTRIBUTING.md](./CONTRIBUTING.md) for high-impact areas:

- `stream-json-guard/vue` composable (`useStreamingJson` for Vue 3)
- `stream-json-guard/solid` primitive (`createStreamingJson` for SolidJS)
- Additional LLM SSE adapters & real-world edge-case test fixtures

## License

MIT
