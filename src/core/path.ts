const SIMPLE_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Append an object property segment to a canonical dot-bracket path. */
export function joinObjectPath(parent: string, key: string): string {
  if (SIMPLE_IDENTIFIER_RE.test(key)) {
    return parent ? `${parent}.${key}` : key;
  }
  const escaped = JSON.stringify(key);
  return parent ? `${parent}[${escaped}]` : `[${escaped}]`;
}

/** Append an array index segment to a canonical dot-bracket path. */
export function joinArrayPath(parent: string, index: number): string {
  return parent ? `${parent}[${index}]` : `[${index}]`;
}

/** Append a segment to an RFC 6902 JSON Pointer path. */
export function joinJsonPointer(parent: string, segment: string | number): string {
  const escaped = String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
  return `${parent}/${escaped}`;
}

/**
 * Normalize either a canonical dot-bracket path ("items[0].name")
 * or an RFC 6902 JSON Pointer ("/items/0/name") to canonical dot-bracket form.
 */
export function normalizeFieldPath(path: string): string {
  if (!path || path === '/') return '';
  if (!path.startsWith('/')) {
    return path.startsWith('.') ? path.slice(1) : path;
  }

  const segments = path
    .slice(1)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));

  let out = '';
  for (const seg of segments) {
    if (/^\d+$/.test(seg) && out !== '') {
      out = joinArrayPath(out, Number(seg));
    } else if (/^\d+$/.test(seg) && out === '') {
      // Allow root array access via "/0"
      out = joinArrayPath('', Number(seg));
    } else {
      out = joinObjectPath(out, seg);
    }
  }
  return out;
}
