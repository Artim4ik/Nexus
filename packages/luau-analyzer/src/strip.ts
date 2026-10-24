/**
 * Comment stripping and string masking for Luau source.
 *
 * `stripComments` returns code of exactly the same length as the input
 * (line/column offsets are preserved) with:
 *  - `--` line comments and `--[[ ]]` / `--[==[ ]==]` block comments blanked
 *    to spaces (newlines kept so line numbers stay intact)
 *  - string literals (`"..."`, `'...'`, long strings `[[...]]` / `[=[...]=]`,
 *    and backtick interpolated strings) preserved verbatim, with a parallel
 *    mask marking which characters belong to a string literal.
 *
 * Detectors use the mask to guarantee that matches inside comments (already
 * blanked) or string literals (masked) never produce graph nodes or edges.
 */

/** Classification of a character position in the stripped source. */
export type StringCharClass = 'none' | 'long' | 'quote'

/** Mask codes stored in the Uint8Array. */
export const STRING_CLASS_NONE = 0
export const STRING_CLASS_LONG = 1
export const STRING_CLASS_QUOTE = 2

export interface StrippedSource {
  /** Source with comments blanked to spaces; string literals preserved. Same length as the input. */
  readonly code: string
  /** Per-character string classification (STRING_CLASS_* codes), parallel to `code`. */
  readonly mask: Uint8Array
}

export function stringClassOf(code: number): StringCharClass {
  switch (code) {
    case STRING_CLASS_LONG:
      return 'long'
    case STRING_CLASS_QUOTE:
      return 'quote'
    default:
      return 'none'
  }
}

/** String classification of the character at `index` (out of range reads as 'none'). */
export function charClassAt(s: StrippedSource, index: number): StringCharClass {
  if (index < 0 || index >= s.mask.length) return 'none'
  return stringClassOf(s.mask[index] ?? STRING_CLASS_NONE)
}

/** True when the character at `index` lies inside a string literal (of any kind). */
export function inString(s: StrippedSource, index: number): boolean {
  return charClassAt(s, index) !== 'none'
}

const CHAR_MINUS = 45
const CHAR_EQUALS = 61
const CHAR_LBRACKET = 91
const CHAR_RBRACKET = 93
const CHAR_DQUOTE = 34
const CHAR_SQUOTE = 39
const CHAR_BACKTICK = 96

export function stripComments(source: string): StrippedSource {
  const n = source.length
  const out: string[] = new Array<string>(n)
  const mask = new Uint8Array(n)
  let i = 0
  while (i < n) {
    const c = source.charCodeAt(i)
    if (c === CHAR_MINUS && source.charCodeAt(i + 1) === CHAR_MINUS) {
      i = stripComment(source, out, mask, i)
      continue
    }
    if (c === CHAR_LBRACKET) {
      const opener = longBracketOpen(source, i)
      if (opener !== null) {
        i = copyLongString(source, out, mask, i, opener)
        continue
      }
    }
    if (c === CHAR_DQUOTE || c === CHAR_SQUOTE || c === CHAR_BACKTICK) {
      i = copyQuotedString(source, out, mask, i)
      continue
    }
    out[i] = source.charAt(i)
    i++
  }
  return { code: out.join(''), mask }
}

interface LongBracket {
  /** Total length of the opener (`[` + `=`* + `[`). */
  readonly length: number
  /** Number of `=` in the bracket level. */
  readonly level: number
}

/** If a long-bracket opener `[` `=`* `[` starts at `i`, return its length and level. */
function longBracketOpen(source: string, i: number): LongBracket | null {
  const n = source.length
  if (source.charCodeAt(i) !== CHAR_LBRACKET) return null
  let k = i + 1
  while (k < n && source.charCodeAt(k) === CHAR_EQUALS) k++
  if (k < n && source.charCodeAt(k) === CHAR_LBRACKET) {
    return { length: k + 1 - i, level: k - i - 1 }
  }
  return null
}

/** True when a long-bracket closer `]` `=`* `]` of `level` starts at `i`. */
function isLongBracketClose(source: string, i: number, level: number): boolean {
  if (source.charCodeAt(i) !== CHAR_RBRACKET) return false
  for (let x = 1; x <= level; x++) {
    if (source.charCodeAt(i + x) !== CHAR_EQUALS) return false
  }
  return source.charCodeAt(i + level + 1) === CHAR_RBRACKET
}

/** Index of the long-bracket closer for `level`, searching from `from`; -1 when unterminated. */
function findLongBracketClose(source: string, from: number, level: number): number {
  const n = source.length
  let m = from
  while (m < n) {
    if (source.charCodeAt(m) === CHAR_RBRACKET && isLongBracketClose(source, m, level)) return m
    m++
  }
  return -1
}

/** Blank a `--` comment starting at `i`; returns the index after the comment. Mask stays 'none' (content is spaces). */
function stripComment(source: string, out: string[], mask: Uint8Array, i: number): number {
  const n = source.length
  out[i] = ' '
  out[i + 1] = ' '
  const j = i + 2
  let k = j
  while (k < n && source.charCodeAt(k) === CHAR_EQUALS) k++
  if (k < n && source.charCodeAt(k) === CHAR_LBRACKET) {
    // Block comment: --[ [* [ ... ] [* ]
    const level = k - j
    const bodyStart = k + 1
    const close = findLongBracketClose(source, bodyStart, level)
    const end = close >= 0 ? close + level + 2 : n
    for (let x = i; x < end; x++) {
      out[x] = source.charAt(x) === '\n' ? '\n' : ' '
    }
    return end
  }
  // Line comment: up to (not including) the newline.
  let m = j
  while (m < n && source.charAt(m) !== '\n') {
    out[m] = ' '
    m++
  }
  return m
}

/** Copy a long string starting at `i` verbatim, masking it as 'long'; returns the index after it. */
function copyLongString(
  source: string,
  out: string[],
  mask: Uint8Array,
  i: number,
  opener: LongBracket,
): number {
  const n = source.length
  const bodyStart = i + opener.length
  const close = findLongBracketClose(source, bodyStart, opener.level)
  const end = close >= 0 ? close + opener.level + 2 : n
  for (let x = i; x < end; x++) {
    out[x] = source.charAt(x)
    mask[x] = STRING_CLASS_LONG
  }
  return end
}

/** Copy a quoted string starting at `i` verbatim, masking it as 'quote'; returns the index after it. */
function copyQuotedString(source: string, out: string[], mask: Uint8Array, i: number): number {
  const n = source.length
  const quote = source.charAt(i)
  let m = i + 1
  while (m < n) {
    const ch = source.charAt(m)
    if (ch === '\\') {
      m += 2 // escaped character (covers \" \' \` and line continuations)
      continue
    }
    if (ch === quote) {
      m++
      break
    }
    if (ch === '\n') break // Luau strings cannot contain raw newlines
    m++
  }
  const end = Math.min(m, n)
  for (let x = i; x < end; x++) {
    out[x] = source.charAt(x)
    mask[x] = STRING_CLASS_QUOTE
  }
  return end
}
