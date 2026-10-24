import { describe, expect, it } from 'vitest'
import { generateIngestKey, generateInviteCode, roleAtLeast } from '../src/auth.js'
import { parseDocName } from '../src/collab/index.js'

describe('role hierarchy', () => {
  it('orders owner > editor > viewer', () => {
    expect(roleAtLeast('owner', 'editor')).toBe(true)
    expect(roleAtLeast('owner', 'owner')).toBe(true)
    expect(roleAtLeast('editor', 'viewer')).toBe(true)
    expect(roleAtLeast('viewer', 'editor')).toBe(false)
    expect(roleAtLeast('viewer', 'owner')).toBe(false)
  })
})

describe('secret generators', () => {
  it('invite codes are 10 chars from the unambiguous alphabet', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateInviteCode()
      expect(code).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{10}$/)
    }
  })

  it('ingest keys are 43-char base64url (32 bytes entropy)', () => {
    const key = generateIngestKey()
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(generateIngestKey()).not.toBe(key)
  })
})

describe('document names', () => {
  it('parses ws:{workspaceId}:{docId}', () => {
    expect(parseDocName('ws:00000000-0000-0000-0000-000000000001:home')).toEqual({
      workspaceId: '00000000-0000-0000-0000-000000000001',
      docId: 'home',
    })
  })

  it('falls back for unnamespaced docs', () => {
    expect(parseDocName('plain-doc')).toEqual({ workspaceId: null, docId: 'plain-doc' })
  })
})
