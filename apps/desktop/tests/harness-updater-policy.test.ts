import { describe, expect, it } from 'vitest'
import {
  canCheckForReleaseUpdates, RELEASE_CHANNEL_UNCONFIGURED, updaterErrorMessage,
} from '../electron/main/updater-policy'

describe('NEXUS private GitHub update-channel policy', () => {
  it('does not query private GitHub releases from a packaged test installer by default', () => {
    expect(canCheckForReleaseUpdates(true, undefined)).toBe(false)
    expect(canCheckForReleaseUpdates(true, '')).toBe(false)
    expect(canCheckForReleaseUpdates(true, '0')).toBe(false)
    expect(canCheckForReleaseUpdates(false, '1')).toBe(false)
    expect(RELEASE_CHANNEL_UNCONFIGURED).toContain('GitHub Actions')
  })

  it('only opts into a configured release publisher with an exact flag', () => {
    expect(canCheckForReleaseUpdates(true, '1')).toBe(true)
    expect(canCheckForReleaseUpdates(true, 'true')).toBe(false)
  })

  it('translates private releases.atom 404 without leaking response cookies or headers', () => {
    const raw = '404 "method: GET url: https://github.com/Artim4ik/Nexus/releases.atom\\n\\nPlease double check authentication token" Headers: {"set-cookie":["_gh_sess=SENSITIVE_SESSION_TOKEN"],"authorization":"Bearer PRIVATE"}'
    const result = updaterErrorMessage(new Error(raw))
    expect(result).toContain('GitHub Releases')
    expect(result).not.toContain('_gh_sess')
    expect(result).not.toContain('PRIVATE')
    expect(result).not.toContain('SENSITIVE')
    expect(result).not.toContain('Headers')
    expect(result).not.toContain('releases.atom')
  })

  it('uses a generic safe message for unexpected updater exceptions', () => {
    const result = updaterErrorMessage(new Error('secret token abc: connection reset'))
    expect(result).toContain('обновления')
    expect(result).not.toContain('abc')
  })
})
