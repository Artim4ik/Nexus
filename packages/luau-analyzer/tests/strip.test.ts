import { describe, expect, it } from 'vitest'
import { charClassAt, inString, stripComments } from '../src/strip.js'

function maskString(code: string, mask: Uint8Array): string {
  let out = ''
  for (let i = 0; i < code.length; i++) {
    const v = mask[i] ?? 0
    out += v === 1 ? 'l' : v === 2 ? 'q' : '.'
  }
  return out
}

function newlinePositions(s: string): number[] {
  const pos: number[] = []
  for (let i = 0; i < s.length; i++) {
    if (s.charAt(i) === '\n') pos.push(i)
  }
  return pos
}

describe('stripComments', () => {
  it('preserves length and newline offsets', () => {
    const src = 'local a = 1 --[[ c\nc ]] local b = 2 -- z\nlocal s = "x"\n'
    const st = stripComments(src)
    expect(st.code.length).toBe(src.length)
    expect(newlinePositions(st.code)).toEqual(newlinePositions(src))
    expect(st.mask.length).toBe(src.length)
  })

  it('blanks line comments to spaces', () => {
    const src = 'local x = 1 -- ignore me'
    const st = stripComments(src)
    expect(st.code.startsWith('local x = 1 ')).toBe(true)
    expect(st.code.slice(12)).toBe(' '.repeat('-- ignore me'.length))
  })

  it('blanks block comments but keeps newlines', () => {
    const src = 'local a --[[ remove\nthis ]] local b = 2'
    const st = stripComments(src)
    expect(st.code).not.toContain('remove')
    expect(st.code).not.toContain('this')
    expect(st.code.endsWith('local b = 2')).toBe(true)
    expect(st.code.indexOf('\n')).toBe(src.indexOf('\n'))
  })

  it('handles leveled block comments with inner brackets', () => {
    const src = '--[==[ has ]] and ]=] inside ]==] tail()'
    const st = stripComments(src)
    expect(st.code).toContain('tail()')
    expect(st.code).not.toContain('has')
  })

  it('treats ----[[ as a line comment', () => {
    const src = 'x ----[[ block?\ny'
    const st = stripComments(src)
    expect(st.code).not.toContain('block')
    expect(st.code.endsWith('y')).toBe(true)
  })

  it('preserves quoted strings and masks them as quote', () => {
    const src = 'local s = "FireServer:OnServerEvent"'
    const st = stripComments(src)
    expect(st.code).toBe(src)
    const q = src.indexOf('"')
    expect(charClassAt(st, q)).toBe('quote')
    expect(charClassAt(st, q + 1)).toBe('quote')
    expect(charClassAt(st, src.length - 1)).toBe('quote')
    expect(charClassAt(st, src.indexOf('local'))).toBe('none')
    expect(inString(st, src.indexOf('FireServer'))).toBe(true)
  })

  it('masks long strings as long', () => {
    const src = 'local s = [[FireServer]]'
    const st = stripComments(src)
    expect(st.code).toBe(src)
    expect(charClassAt(st, src.indexOf('[['))).toBe('long')
    expect(charClassAt(st, src.indexOf('FireServer'))).toBe('long')
    expect(charClassAt(st, src.length - 1)).toBe('long')
  })

  it('masks leveled long strings until the matching close', () => {
    const src = 'local s = [==[ has ]] inside ]==] tail'
    const st = stripComments(src)
    const from = src.indexOf('[==[')
    expect(maskString(st.code, st.mask).slice(from, src.indexOf(']==]') + 4)).toBe(
      'l'.repeat(src.indexOf(']==]') + 4 - from),
    )
    expect(charClassAt(st, src.indexOf('tail'))).toBe('none')
  })

  it('masks unterminated long strings to end of input', () => {
    const src = 'local s = [==[b]=]==]'
    const st = stripComments(src)
    const from = src.indexOf('[==[')
    expect(maskString(st.code, st.mask).slice(from)).toBe('l'.repeat(src.length - from))
  })

  it('honors backslash escapes inside quoted strings', () => {
    const src = 'local s = "a\\"b" and more'
    const st = stripComments(src)
    const first = src.indexOf('"')
    const last = src.lastIndexOf('"')
    expect(maskString(st.code, st.mask).slice(first, last + 1)).toMatch(/^q+$/)
    expect(charClassAt(st, src.indexOf(' and'))).toBe('none')
  })

  it('honors escapes in single-quoted strings', () => {
    const src = "local t = 'it\\'s' after"
    const st = stripComments(src)
    const first = src.indexOf("'")
    const last = src.lastIndexOf("'")
    expect(maskString(st.code, st.mask).slice(first, last + 1)).toMatch(/^q+$/)
    expect(charClassAt(st, src.indexOf(' after'))).toBe('none')
  })

  it('does not treat -- inside strings as comments', () => {
    const src = 'local s = "-- no"'
    const st = stripComments(src)
    expect(st.code).toBe(src)
    expect(charClassAt(st, src.indexOf('--'))).toBe('quote')
  })

  it('does not treat [[ inside quoted strings as long strings', () => {
    const src = 'local s = "[[x]]" tail'
    const st = stripComments(src)
    expect(st.code).toBe(src)
    expect(charClassAt(st, src.indexOf('[['))).toBe('quote')
    expect(charClassAt(st, src.indexOf('tail'))).toBe('none')
  })

  it('masks quotes and dashes inside long strings', () => {
    const src = 'local a = [[ keep "q" -- c ]] local b = 2'
    const st = stripComments(src)
    expect(st.code).toBe(src)
    expect(charClassAt(st, src.indexOf('keep'))).toBe('long')
    expect(charClassAt(st, src.indexOf('local b'))).toBe('none')
  })

  it('handles unterminated block comments gracefully', () => {
    const src = 'local a = 1 --[[ oops\nstill here'
    const st = stripComments(src)
    expect(st.code.length).toBe(src.length)
    expect(st.code).toContain('\n')
    expect(st.code).not.toContain('oops')
    expect(st.code).not.toContain('still')
  })

  it('stops unterminated quotes at the newline', () => {
    const src = 'local s = "abc\ndef'
    const st = stripComments(src)
    expect(st.code).toBe(src)
    expect(charClassAt(st, src.indexOf('"'))).toBe('quote')
    expect(charClassAt(st, src.indexOf('def'))).toBe('none')
  })

  it('masks backtick interpolated strings', () => {
    const src = 'local s = `interp {x}` after'
    const st = stripComments(src)
    expect(st.code).toBe(src)
    expect(charClassAt(st, src.indexOf('`'))).toBe('quote')
    expect(charClassAt(st, src.indexOf('after'))).toBe('none')
  })

  it('blanks quotes and apostrophes inside comments', () => {
    const src = `-- don't "panic"\nlocal ok = 1`
    const st = stripComments(src)
    expect(st.code).not.toContain("don't")
    expect(st.code).not.toContain('panic')
    expect(st.code.endsWith('local ok = 1')).toBe(true)
  })

  it('leaves comment regions as plain spaces with class none', () => {
    const src = '--[[x]]local a'
    const st = stripComments(src)
    expect(charClassAt(st, 2)).toBe('none')
    expect(st.code.charAt(2)).toBe(' ')
    expect(st.code.endsWith('local a')).toBe(true)
  })

  it('handles empty source', () => {
    const st = stripComments('')
    expect(st.code).toBe('')
    expect(st.mask.length).toBe(0)
  })
})
