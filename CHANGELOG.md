# Changelog

All notable changes to `stream-json-guard` will be documented in this file.

## [0.1.0] - 2026-12-09

### Added
- Zero-dependency recursive-descent partial JSON parser (`parsePartialJson`, `createStreamParser`, `guardStream`) with automatic prose/markdown-fence extraction and LLM JSON repair.
- Path-level completeness tracking (`fields`, `completedFields`, `getFieldState`, `isFieldComplete`).
- Incremental `changedPaths` and RFC 6902 `patches` (`computeSnapshotDiff`).
- Standard Schema v1 (`Zod`, `Valibot`, `ArkType`, sync and async validators) integration via `schema` and `partialSchema`.
- Server-Sent Events (SSE) helpers (`stream-json-guard/sse`) for OpenAI, Anthropic, Gemini, and custom streams.
- React hook (`stream-json-guard/react`, `useStreamingJson`) with automatic `AbortController` cleanup and field completion callbacks.
