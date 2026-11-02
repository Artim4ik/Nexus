/**
 * Packaging CI uploads artifacts but does not publish GitHub Releases.
 * The NEXUS repository is private; querying /releases.atom unauthenticated
 * returns 404, and distributing GitHub credentials with an installer is unsafe.
 *
 * Only deployments with an explicitly configured update channel may enable
 * GitHub release checks. Never perform automatic unauthenticated checks by
 * default for the private development installer.
 */
export function canCheckForReleaseUpdates(packaged: boolean, optIn: string | undefined): boolean {
  return packaged && optIn === '1'
}

export const RELEASE_CHANNEL_UNCONFIGURED =
  'Автообновление не настроено для приватной сборки NEXUS. Новую версию установи из проверенных GitHub Actions артефактов.'

/** Do not propagate HTTP response headers (which can contain cookies) to the UI. */
export function updaterErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/releases\.atom|\b(?:401|403|404)\b|not found|authentication token/i.test(message)) {
    return 'Канал GitHub Releases недоступен или не авторизован. Проверь настройку публикации релизов.'
  }
  return 'Не удалось проверить обновления. Проверь доступность настроенного канала релизов.'
}
