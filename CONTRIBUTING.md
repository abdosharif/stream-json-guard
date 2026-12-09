# Contributing to stream-json-guard

Thank you for helping make `stream-json-guard` rock-solid!

## High-Impact Areas for Contributions

1. **Framework Adapters:** Lightweight subpath hooks/stores for Vue (`stream-json-guard/vue`), Svelte (`stream-json-guard/svelte`), Solid (`stream-json-guard/solid`), or Angular.
2. **LLM SSE Provider Formats:** Additional SSE event formats and tool-calling payloads inside `src/sse.ts`.
3. **Parser Edge-Case Fixtures:** Real-world malformed LLM outputs (escaped quotes, truncated surrogate pairs, mixed markdown prose) added as regression tests in `tests/`.
4. **Performance Benchmarks:** Throughput and memory allocation benchmarks for large multi-megabyte streams.

## Local Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

## Guidelines

- Keep **zero runtime dependencies** in `package.json`.
- Ensure all new exports remain Edge/Browser/Node compatible (avoid Node-only built-ins in `src/`).
- Include Vitest regression tests for every bugfix or feature.
