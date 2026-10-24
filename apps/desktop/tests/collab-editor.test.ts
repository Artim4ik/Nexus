/**
 * Pure-function tests for the multiplayer editor bridge.
 */
import { describe, expect, it } from 'vitest'
import { mdToHtml, collabDocName } from '../src/components/CollabEditor'

describe('mdToHtml bootstrap converter', () => {
  it('renders headings, bold, italics, code and lists', () => {
    const html = mdToHtml('# Title\nsome **bold** and *ital* and `code`\n- item one\n- item two')
    expect(html).toContain('<h1>Title</h1>')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<em>ital</em>')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('<ul><li>item one</li><li>item two</li></ul>')
  })

  it('escapes html entities to avoid injected markup', () => {
    const html = mdToHtml('hello <script>alert(1)</script>')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('wraps wikilinks in a marked span', () => {
    const html = mdToHtml('see [[Tutorial Fix]]')
    expect(html).toContain('[[')
    expect(html).toContain('data-wikilink="Tutorial Fix"')
  })
})

describe('collabDocName', () => {
  it('scopes documents per workspace', () => {
    expect(collabDocName('ws-1', 'doc-9')).toBe('ws:ws-1:doc-9')
  })
})
