import { StreamJsonParseError } from '../errors.js';
import type { FieldMap } from '../types.js';
import { joinArrayPath, joinObjectPath } from './path.js';

export interface InternalParseConfig {
  extractJson: 'auto' | 'strict';
  repair: boolean;
  partialStrings: boolean;
  partialNumbers: boolean;
  isFinished: boolean;
}

export interface InternalParseResult {
  hasValue: boolean;
  data: unknown;
  complete: boolean;
  fields: FieldMap;
  repairedJson: string | null;
  error: StreamJsonParseError | null;
}

interface ValueParseOutcome {
  emitted: boolean;
  value: unknown;
  complete: boolean;
}

interface StringParseOutcome {
  value: string;
  closed: boolean;
}

const VALID_JSON_DIRECT_START = /[\{\[\"\'\-0-9]/;
const FENCE_WITH_NEWLINE_RE = /```(?:jsonc?|JSONC?)?[ \t]*\r?\n/;
const INCOMPLETE_FENCE_AT_START_RE = /^`{1,3}(?:[A-Za-z0-9_-]*)?$/;

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isHexDigit(ch: string): boolean {
  return (
    (ch >= '0' && ch <= '9') ||
    (ch >= 'a' && ch <= 'f') ||
    (ch >= 'A' && ch <= 'F')
  );
}

function isIdentStart(ch: string): boolean {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    ch === '_' ||
    ch === '$'
  );
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch) || ch === '-';
}

/**
 * Locate the start offset of JSON inside raw LLM text.
 * Returns -1 when no JSON root has started yet (e.g. prose preamble or incomplete markdown fence).
 */
function findJsonStartOffset(
  input: string,
  extractJson: 'auto' | 'strict',
  repair: boolean,
): number {
  const len = input.length;
  let pos = 0;
  while (pos < len && isWhitespace(input[pos]!)) pos++;

  if (pos >= len) return -1;

  if (extractJson === 'strict') {
    return pos;
  }

  const first = input[pos]!;

  // Case 1: Input directly begins with an unmistakable JSON token start.
  if (
    first === '{' ||
    first === '[' ||
    first === '"' ||
    first === '-' ||
    isDigit(first) ||
    (repair && first === "'")
  ) {
    return pos;
  }

  // Case 2: Input starts with markdown code fence (`...` or ```json\n...)
  if (first === '`') {
    const slice = input.slice(pos);
    const fenceMatch = FENCE_WITH_NEWLINE_RE.exec(slice);
    if (fenceMatch) {
      let afterFence = pos + fenceMatch.index + fenceMatch[0].length;
      while (afterFence < len && isWhitespace(input[afterFence]!)) afterFence++;
      return afterFence < len ? afterFence : -1;
    }
    if (INCOMPLETE_FENCE_AT_START_RE.test(slice)) {
      return -1;
    }
  }

  // Case 3: Search ahead for a markdown JSON fence inside surrounding prose.
  const fencedMatch = FENCE_WITH_NEWLINE_RE.exec(input.slice(pos));
  if (fencedMatch) {
    let afterFence = pos + fencedMatch.index + fencedMatch[0].length;
    while (afterFence < len && isWhitespace(input[afterFence]!)) afterFence++;
    if (afterFence >= len) return -1;
    const ch = input[afterFence]!;
    if (
      ch === '{' ||
      ch === '[' ||
      ch === '"' ||
      ch === '-' ||
      isDigit(ch) ||
      ch === 't' ||
      ch === 'f' ||
      ch === 'n' ||
      (repair && (ch === "'" || ch === 'T' || ch === 'F' || ch === 'N'))
    ) {
      return afterFence;
    }
  }

  // Case 4: Bare root literal ("true", "false", "null") when no object/array exists.
  const trimmed = input.slice(pos).trimEnd();
  if (
    'true'.startsWith(trimmed) ||
    'false'.startsWith(trimmed) ||
    'null'.startsWith(trimmed) ||
    (repair &&
      ('True'.startsWith(trimmed) ||
        'False'.startsWith(trimmed) ||
        'None'.startsWith(trimmed)))
  ) {
    return pos;
  }

  // Case 5: Prose followed by `{` or `[`.
  for (let i = pos; i < len; i++) {
    const ch = input[i]!;
    if (ch === '{' || ch === '[') {
      return i;
    }
  }

  // Allow direct parsing when caller passed invalid strict-ish starting char if no prose matched
  if (VALID_JSON_DIRECT_START.test(first)) {
    return pos;
  }

  return -1;
}

class PartialJsonParser {
  private pos: number;
  private readonly len: number;
  private readonly fields: FieldMap = {};
  private syntaxError: StreamJsonParseError | null = null;

  constructor(
    private readonly input: string,
    startPos: number,
    private readonly config: InternalParseConfig,
  ) {
    this.pos = startPos;
    this.len = input.length;
  }

  public parse(): InternalParseResult {
    const rootOutcome = this.parseValue('');

    if (!rootOutcome.emitted) {
      if (this.syntaxError) {
        return {
          hasValue: false,
          data: undefined,
          complete: false,
          fields: {},
          repairedJson: null,
          error: this.syntaxError,
        };
      }
      if (this.config.isFinished) {
        return {
          hasValue: false,
          data: undefined,
          complete: false,
          fields: {},
          repairedJson: null,
          error: new StreamJsonParseError(
            'Unexpected end of JSON stream before a value could be parsed',
            this.input,
            this.pos,
          ),
        };
      }
      return {
        hasValue: false,
        data: undefined,
        complete: false,
        fields: {},
        repairedJson: null,
        error: null,
      };
    }

    this.fields[''] = rootOutcome.complete ? 'complete' : 'streaming';

    if (rootOutcome.complete && this.config.extractJson === 'strict') {
      this.skipTrivia();
      if (this.pos < this.len && !this.syntaxError) {
        this.syntaxError = new StreamJsonParseError(
          `Unexpected trailing token "${this.input[this.pos]}" at position ${this.pos}`,
          this.input,
          this.pos,
        );
      }
    }

    let error: StreamJsonParseError | null = this.syntaxError;
    if (!error && this.config.isFinished && !rootOutcome.complete) {
      error = new StreamJsonParseError(
        'Unexpected end of JSON stream while value was still open',
        this.input,
        this.len,
      );
    }

    let repairedJson: string | null = null;
    try {
      repairedJson = JSON.stringify(rootOutcome.value);
    } catch {
      repairedJson = null;
    }

    return {
      hasValue: true,
      data: rootOutcome.value,
      complete: rootOutcome.complete && !error,
      fields: this.fields,
      repairedJson,
      error,
    };
  }

  private setError(message: string): void {
    if (!this.syntaxError) {
      this.syntaxError = new StreamJsonParseError(message, this.input, this.pos);
    }
  }

  private skipTrivia(): void {
    while (this.pos < this.len) {
      const ch = this.input[this.pos]!;
      if (isWhitespace(ch)) {
        this.pos++;
        continue;
      }
      if (this.config.repair && ch === '/') {
        const next = this.input[this.pos + 1];
        if (next === '/') {
          this.pos += 2;
          while (this.pos < this.len && this.input[this.pos] !== '\n') {
            this.pos++;
          }
          continue;
        }
        if (next === '*') {
          this.pos += 2;
          let closed = false;
          while (this.pos + 1 < this.len) {
            if (
              this.input[this.pos] === '*' &&
              this.input[this.pos + 1] === '/'
            ) {
              this.pos += 2;
              closed = true;
              break;
            }
            this.pos++;
          }
          if (!closed) {
            this.pos = this.len;
          }
          continue;
        }
      }
      break;
    }
  }

  private parseValue(path: string): ValueParseOutcome {
    this.skipTrivia();
    if (this.pos >= this.len) {
      return { emitted: false, value: undefined, complete: false };
    }

    const ch = this.input[this.pos]!;

    if (ch === '{') {
      return this.parseObject(path);
    }
    if (ch === '[') {
      return this.parseArray(path);
    }
    if (ch === '"' || (this.config.repair && ch === "'")) {
      const strOutcome = this.parseString(ch);
      if (!strOutcome.closed && !this.config.partialStrings) {
        return { emitted: false, value: undefined, complete: false };
      }
      return {
        emitted: true,
        value: strOutcome.value,
        complete: strOutcome.closed,
      };
    }
    if (ch === '-' || isDigit(ch)) {
      return this.parseNumber();
    }
    if (
      ch === 't' ||
      ch === 'f' ||
      ch === 'n' ||
      (this.config.repair && (ch === 'T' || ch === 'F' || ch === 'N'))
    ) {
      return this.parseLiteral();
    }

    this.setError(`Unexpected token "${ch}" at position ${this.pos}`);
    return { emitted: false, value: undefined, complete: false };
  }

  private parseObject(path: string): ValueParseOutcome {
    this.pos++; // consume '{'
    const obj: Record<string, unknown> = {};

    while (true) {
      this.skipTrivia();
      if (this.pos >= this.len) {
        return { emitted: true, value: obj, complete: false };
      }

      if (this.input[this.pos] === '}') {
        this.pos++;
        return { emitted: true, value: obj, complete: true };
      }

      // Read property key
      let key: string;
      const keyChar = this.input[this.pos]!;

      if (keyChar === '"' || (this.config.repair && keyChar === "'")) {
        const keyOutcome = this.parseString(keyChar);
        if (!keyOutcome.closed) {
          // Key string is truncated at EOF; do not invent partial property keys.
          return { emitted: true, value: obj, complete: false };
        }
        key = keyOutcome.value;
      } else if (this.config.repair && isIdentStart(keyChar)) {
        const start = this.pos;
        while (this.pos < this.len && isIdentPart(this.input[this.pos]!)) {
          this.pos++;
        }
        if (this.pos >= this.len) {
          return { emitted: true, value: obj, complete: false };
        }
        key = this.input.slice(start, this.pos);
      } else {
        this.setError(
          `Expected object property key at position ${this.pos}, got "${keyChar}"`,
        );
        return { emitted: true, value: obj, complete: false };
      }

      this.skipTrivia();
      if (this.pos >= this.len) {
        return { emitted: true, value: obj, complete: false };
      }

      if (this.input[this.pos] !== ':') {
        this.setError(
          `Expected ":" after key "${key}" at position ${this.pos}`,
        );
        return { emitted: true, value: obj, complete: false };
      }
      this.pos++; // consume ':'

      const childPath = joinObjectPath(path, key);
      const valOutcome = this.parseValue(childPath);

      if (!valOutcome.emitted) {
        return { emitted: true, value: obj, complete: false };
      }

      obj[key] = valOutcome.value;
      this.fields[childPath] = valOutcome.complete ? 'complete' : 'streaming';

      if (this.syntaxError) {
        return { emitted: true, value: obj, complete: false };
      }

      this.skipTrivia();
      if (this.pos >= this.len) {
        return { emitted: true, value: obj, complete: false };
      }

      const delimiter = this.input[this.pos]!;
      if (delimiter === ',') {
        this.pos++;
        this.skipTrivia();
        if (this.pos < this.len && this.input[this.pos] === '}') {
          if (this.config.repair) {
            this.pos++;
            return { emitted: true, value: obj, complete: true };
          }
          this.setError(`Trailing comma in object at position ${this.pos}`);
          return { emitted: true, value: obj, complete: false };
        }
        continue;
      }

      if (delimiter === '}') {
        this.pos++;
        return { emitted: true, value: obj, complete: true };
      }

      this.setError(
        `Expected "," or "}" in object at position ${this.pos}, got "${delimiter}"`,
      );
      return { emitted: true, value: obj, complete: false };
    }
  }

  private parseArray(path: string): ValueParseOutcome {
    this.pos++; // consume '['
    const arr: unknown[] = [];

    while (true) {
      this.skipTrivia();
      if (this.pos >= this.len) {
        return { emitted: true, value: arr, complete: false };
      }

      if (this.input[this.pos] === ']') {
        this.pos++;
        return { emitted: true, value: arr, complete: true };
      }

      const index = arr.length;
      const childPath = joinArrayPath(path, index);
      const valOutcome = this.parseValue(childPath);

      if (!valOutcome.emitted) {
        return { emitted: true, value: arr, complete: false };
      }

      arr.push(valOutcome.value);
      this.fields[childPath] = valOutcome.complete ? 'complete' : 'streaming';

      if (this.syntaxError) {
        return { emitted: true, value: arr, complete: false };
      }

      this.skipTrivia();
      if (this.pos >= this.len) {
        return { emitted: true, value: arr, complete: false };
      }

      const delimiter = this.input[this.pos]!;
      if (delimiter === ',') {
        this.pos++;
        this.skipTrivia();
        if (this.pos < this.len && this.input[this.pos] === ']') {
          if (this.config.repair) {
            this.pos++;
            return { emitted: true, value: arr, complete: true };
          }
          this.setError(`Trailing comma in array at position ${this.pos}`);
          return { emitted: true, value: arr, complete: false };
        }
        continue;
      }

      if (delimiter === ']') {
        this.pos++;
        return { emitted: true, value: arr, complete: true };
      }

      this.setError(
        `Expected "," or "]" in array at position ${this.pos}, got "${delimiter}"`,
      );
      return { emitted: true, value: arr, complete: false };
    }
  }

  private parseString(quote: string): StringParseOutcome {
    this.pos++; // consume opening quote
    let out = '';

    while (this.pos < this.len) {
      const ch = this.input[this.pos]!;

      if (ch === quote) {
        this.pos++;
        return { value: out, closed: true };
      }

      if (ch === '\\') {
        if (this.pos + 1 >= this.len) {
          // Truncated escape at EOF: stop cleanly so stray '\' does not flicker.
          this.pos = this.len;
          return { value: out, closed: false };
        }

        const esc = this.input[this.pos + 1]!;
        switch (esc) {
          case '"':
            out += '"';
            this.pos += 2;
            break;
          case "'":
            out += "'";
            this.pos += 2;
            break;
          case '\\':
            out += '\\';
            this.pos += 2;
            break;
          case '/':
            out += '/';
            this.pos += 2;
            break;
          case 'b':
            out += '\b';
            this.pos += 2;
            break;
          case 'f':
            out += '\f';
            this.pos += 2;
            break;
          case 'n':
            out += '\n';
            this.pos += 2;
            break;
          case 'r':
            out += '\r';
            this.pos += 2;
            break;
          case 't':
            out += '\t';
            this.pos += 2;
            break;
          case 'u': {
            if (this.pos + 5 >= this.len) {
              // Truncated \uXXXX sequence at EOF: strip incomplete escape cleanly.
              this.pos = this.len;
              return { value: out, closed: false };
            }
            const hex = this.input.slice(this.pos + 2, this.pos + 6);
            if (
              isHexDigit(hex[0]!) &&
              isHexDigit(hex[1]!) &&
              isHexDigit(hex[2]!) &&
              isHexDigit(hex[3]!)
            ) {
              out += String.fromCharCode(parseInt(hex, 16));
              this.pos += 6;
            } else if (this.config.repair) {
              out += 'u';
              this.pos += 2;
            } else {
              this.setError(`Invalid unicode escape "\\u${hex}" at position ${this.pos}`);
              return { value: out, closed: false };
            }
            break;
          }
          default:
            if (this.config.repair) {
              out += esc;
              this.pos += 2;
            } else {
              this.setError(`Invalid escape "\\${esc}" at position ${this.pos}`);
              return { value: out, closed: false };
            }
        }
        continue;
      }

      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        if (this.config.repair) {
          out += ch;
          this.pos++;
          continue;
        }
        this.setError(`Unescaped control character in string at position ${this.pos}`);
        return { value: out, closed: false };
      }

      // Fast-path scan for plain characters
      const runStart = this.pos;
      this.pos++;
      while (this.pos < this.len) {
        const c = this.input[this.pos]!;
        if (c === quote || c === '\\' || c.charCodeAt(0) < 0x20) {
          break;
        }
        this.pos++;
      }
      out += this.input.slice(runStart, this.pos);
    }

    return { value: out, closed: false };
  }

  private parseNumber(): ValueParseOutcome {
    const start = this.pos;

    if (this.input[this.pos] === '-') {
      this.pos++;
    }

    const intStart = this.pos;
    if (this.pos < this.len && this.input[this.pos] === '0') {
      this.pos++;
    } else {
      while (this.pos < this.len && isDigit(this.input[this.pos]!)) {
        this.pos++;
      }
    }

    if (this.pos === intStart) {
      // Only '-' appeared before EOF (or invalid char after '-')
      if (this.pos >= this.len && !this.config.isFinished) {
        return { emitted: false, value: undefined, complete: false };
      }
      this.setError(`Invalid number at position ${start}`);
      return { emitted: false, value: undefined, complete: false };
    }

    // Track last valid numeric boundary so truncated "12." or "1e-" still yields 12 cleanly.
    let lastValidEnd = this.pos;
    let truncatedSuffix = false;

    if (this.pos < this.len && this.input[this.pos] === '.') {
      this.pos++;
      const fracStart = this.pos;
      while (this.pos < this.len && isDigit(this.input[this.pos]!)) {
        this.pos++;
      }
      if (this.pos === fracStart) {
        if (this.pos >= this.len && !this.config.isFinished) {
          truncatedSuffix = true;
        } else {
          this.setError(`Invalid decimal number at position ${start}`);
          return { emitted: false, value: undefined, complete: false };
        }
      } else {
        lastValidEnd = this.pos;
      }
    }

    if (
      !truncatedSuffix &&
      this.pos < this.len &&
      (this.input[this.pos] === 'e' || this.input[this.pos] === 'E')
    ) {
      this.pos++;
      if (
        this.pos < this.len &&
        (this.input[this.pos] === '+' || this.input[this.pos] === '-')
      ) {
        this.pos++;
      }
      const expStart = this.pos;
      while (this.pos < this.len && isDigit(this.input[this.pos]!)) {
        this.pos++;
      }
      if (this.pos === expStart) {
        if (this.pos >= this.len && !this.config.isFinished) {
          truncatedSuffix = true;
        } else {
          this.setError(`Invalid exponent in number at position ${start}`);
          return { emitted: false, value: undefined, complete: false };
        }
      } else {
        lastValidEnd = this.pos;
      }
    }

    const endedAtEof = this.pos >= this.len;
    if (endedAtEof && !this.config.isFinished && !this.config.partialNumbers) {
      return { emitted: false, value: undefined, complete: false };
    }

    const numStr = this.input.slice(start, lastValidEnd);
    const num = Number(numStr);
    if (!Number.isFinite(num)) {
      this.setError(`Number out of finite range at position ${start}`);
      return { emitted: false, value: undefined, complete: false };
    }

    // Complete only when a character follows the number (delimiter/whitespace) or stream finished cleanly.
    const complete =
      !truncatedSuffix && (!endedAtEof || this.config.isFinished);

    return {
      emitted: true,
      value: num,
      complete,
    };
  }

  private parseLiteral(): ValueParseOutcome {
    const start = this.pos;
    while (this.pos < this.len && isIdentStart(this.input[this.pos]!)) {
      this.pos++;
    }
    const word = this.input.slice(start, this.pos);
    const endedAtEof = this.pos >= this.len;

    const exact = resolveLiteral(word, this.config.repair);
    if (exact !== undefined) {
      // Wait if next char could be a digit/dash continuing an invalid token? In JSON literals never continue.
      if (!endedAtEof && isDigit(this.input[this.pos]!)) {
        this.setError(`Unexpected token "${word}${this.input[this.pos]}" at position ${start}`);
        return { emitted: false, value: undefined, complete: false };
      }
      return {
        emitted: true,
        value: exact.value,
        complete: true,
      };
    }

    if (endedAtEof && !this.config.isFinished && isLiteralPrefix(word, this.config.repair)) {
      return { emitted: false, value: undefined, complete: false };
    }

    this.setError(`Unexpected literal "${word}" at position ${start}`);
    return { emitted: false, value: undefined, complete: false };
  }
}

function resolveLiteral(
  word: string,
  repair: boolean,
): { value: boolean | null } | undefined {
  if (word === 'true') return { value: true };
  if (word === 'false') return { value: false };
  if (word === 'null') return { value: null };
  if (repair) {
    if (word === 'True') return { value: true };
    if (word === 'False') return { value: false };
    if (word === 'None') return { value: null };
  }
  return undefined;
}

function isLiteralPrefix(word: string, repair: boolean): boolean {
  if (
    'true'.startsWith(word) ||
    'false'.startsWith(word) ||
    'null'.startsWith(word)
  ) {
    return true;
  }
  if (
    repair &&
    ('True'.startsWith(word) ||
      'False'.startsWith(word) ||
      'None'.startsWith(word))
  ) {
    return true;
  }
  return false;
}

/** Run the deterministic partial JSON parser over an accumulated buffer. */
export function runPartialParse(
  input: string,
  config: InternalParseConfig,
): InternalParseResult {
  const startPos = findJsonStartOffset(input, config.extractJson, config.repair);

  if (startPos === -1) {
    if (config.isFinished) {
      return {
        hasValue: false,
        data: undefined,
        complete: false,
        fields: {},
        repairedJson: null,
        error: new StreamJsonParseError(
          'No JSON content found in stream',
          input,
          0,
        ),
      };
    }
    return {
      hasValue: false,
      data: undefined,
      complete: false,
      fields: {},
      repairedJson: null,
      error: null,
    };
  }

  return new PartialJsonParser(input, startPos, config).parse();
}
