import { describe, expect, it } from 'vitest'
import { ROBLOX_SCOPES, robloxOAuthResultHtml } from '../electron/roblox/oauth'

describe('Roblox Analytics OAuth safety and read-only permissions', () => {
  it('only requests the analytics read permission, not write or alerts scopes', () => {
    const scopes = ROBLOX_SCOPES.split(' ')
    expect(scopes).toContain('openid')
    expect(scopes).toContain('profile')
    expect(scopes).toContain('universe.analytics:read')
    expect(scopes.every(scope => !scope.endsWith(':write'))).toBe(true)
    expect(scopes.every(scope => !scope.includes('.alert:'))).toBe(true)
  })

  it('renders a stable success page without tokens or dynamic query parameters', () => {
    const result = robloxOAuthResultHtml(true)
    expect(result).toContain('Roblox authorization complete')
    expect(result).toContain('verified')
    expect(result).not.toContain('access_token')
    expect(result).not.toContain('client_secret')
  })

  it('returns an honest generic failure page without echoing untrusted OAuth errors', () => {
    const result = robloxOAuthResultHtml(false)
    expect(result).toContain('Roblox authorization failed')
    expect(result).toContain('Return to NEXUS')
    expect(result).not.toContain('<script>')
    expect(result).not.toContain('Connected to Roblox')
  })
})
