/**
 * Roblox analytics wiring panel: shows the self-hosted ingestion endpoint +
 * workspace ingest key, generates the ready-to-paste Luau bootstrap for the
 * nexus-telemetry package, and records an Open Cloud API key (local-only,
 * never sent to the hub).
 */
import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Input, Spinner } from '../components/ui'

export function AnalyticsSetupPanel() {
  const [hubUrl, setHubUrl] = useState<string | null>(null)
  const [ingestKey, setIngestKey] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [revealed, setRevealed] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [gameId, setGameId] = useState('')
  const [openCloudKey, setOpenCloudKey] = useState('')
  const [openCloudSaved, setOpenCloudSaved] = useState(false)
  const [notLoggedIn, setNotLoggedIn] = useState(false)

  useEffect(() => {
    void (async () => {
      const [hub, url] = await Promise.all([
        window.nexus.hub.getState(),
        window.nexus.settings.get('hub.url'),
      ])
      setHubUrl(url)
      setNotLoggedIn(!hub.loggedIn || !hub.activeWorkspaceId)
      if (hub.loggedIn && hub.activeWorkspaceId) {
        setIngestKey(await window.nexus.hub.getIngestKey())
      }
      setGameId((await window.nexus.settings.get('analytics.gameId')) ?? '')
      setOpenCloudKey((await window.nexus.settings.get('analytics.openCloudKey')) ?? '')
      setOpenCloudSaved(Boolean(await window.nexus.settings.get('analytics.openCloudKey')))
      setLoading(false)
    })()
  }, [])

  const ingestUrl = hubUrl ?? 'http://127.0.0.1:8787'
  const keyShown = revealed ? (ingestKey ?? '') : (ingestKey ? `${ingestKey.slice(0, 8)}…${ingestKey.slice(-4)}` : '')

  const copy = async (label: string, text: string): Promise<void> => {
    await navigator.clipboard.writeText(text)
    setCopied(label)
    setTimeout(() => setCopied(null), 1600)
  }

  const luauSnippet = [
    '-- 1) положи пакет NEXUS Telemetry в ReplicatedStorage.Packages.NexusTelemetry',
    '--    (roblox/nexus-telemetry из репозитория NEXUS, Rojo или копированием)',
    'local ReplicatedStorage = game:GetService("ReplicatedStorage")',
    'local Telemetry = require(ReplicatedStorage.Packages.NexusTelemetry)',
    '',
    'Telemetry.init({',
    `\tgameId = "${gameId || 'YOUR-UNIVERSE-ID'}",`,
    `\tingestUrl = "${ingestUrl}",`,
    `\tingestKey = "${ingestKey ?? 'PASTE-INGEST-KEY'}",`,
    '\thttpIngestion = true, -- батчи уходят на NEXUS Hub',
    '})',
    '',
    '-- примеры событий (сервер):',
    'game:GetService("Players").PlayerAdded:Connect(function(player)',
    '\tTelemetry.sessionStart(player)',
    'end)',
    '-- Telemetry.tutorialStep(player, 4)',
    '-- Telemetry.track(player, "first_throw", { distance = 42 })',
    '',
  ].join('\n')

  if (loading) {
    return <Panel title="Подключение аналитики Roblox"><Spinner /></Panel>
  }

  return (
    <Panel title="Подключение аналитики Roblox">
      {notLoggedIn ? (
        <div className="text-[13px] text-dim">
          Подключись к hub-у в <span className="text-accent">Team Workspace</span> (нужен workspace, где ты owner) —
          здесь появится ключ приёма телеметрии и готовый Luau-сниппет для твоей игры.
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {/* endpoint + key */}
          <div className="flex flex-col gap-2">
            <div className="text-[11px] uppercase tracking-wider text-dim/80">Endpoint приёма событий (POST /api/telemetry/batch)</div>
            <div className="flex gap-2 items-center">
              <code className="flex-1 font-mono text-[12px] bg-panel2 border border-edge rounded-lg px-3 py-2 truncate">{ingestUrl}/api/telemetry/batch</code>
              <Button onClick={() => void copy('url', `${ingestUrl}/api/telemetry/batch`)}>{copied === 'url' ? '✓' : 'Копировать'}</Button>
            </div>
            <div className="text-[11px] uppercase tracking-wider text-dim/80 mt-1">Ingest-ключ workspace (owner-only)</div>
            <div className="flex gap-2 items-center">
              <code className="flex-1 font-mono text-[12px] bg-panel2 border border-edge rounded-lg px-3 py-2 truncate">
                {ingestKey ? keyShown : 'недоступен (нужна роль owner в workspace)'}
              </code>
              {ingestKey && (
                <>
                  <Button variant="ghost" onClick={() => setRevealed((v) => !v)}>{revealed ? 'Скрыть' : 'Показать'}</Button>
                  <Button onClick={() => void copy('key', ingestKey)}>{copied === 'key' ? '✓' : 'Копировать'}</Button>
                  <Button
                    variant="danger"
                    onClick={async () => {
                      if (!confirm('Сгенерировать новый ключ? Старый перестанет принимать события сразу.')) return
                      const next = await window.nexus.hub.regenerateIngestKey()
                      if (next) { setIngestKey(next); setRevealed(true) }
                    }}
                  >Ротировать</Button>
                </>
              )}
            </div>
            <div className="text-[11px] text-dim/70">
              Ключ — секрет workspace, а не твой аккаунт: его знают только игровые серверы. Утечка ≠ доступ к данным — ротируй здесь.
            </div>
          </div>

          {/* luau bootstrap */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <div className="text-[11px] uppercase tracking-wider text-dim/80">Bootstrap для игры (Luau)</div>
              <Input
                value={gameId}
                onChange={(e) => {
                  setGameId(e.target.value)
                  void window.nexus.settings.set('analytics.gameId', e.target.value)
                }}
                placeholder="UniverseId из Creator Dashboard"
                className="!text-[12px] max-w-[260px]"
              />
              <Button onClick={() => void copy('luau', luauSnippet)}>{copied === 'luau' ? '✓ Скопировано' : 'Копировать сниппет'}</Button>
            </div>
            <pre className="font-mono text-[11px] leading-relaxed bg-bg border border-edge rounded-xl p-3 overflow-x-auto max-h-72">{luauSnippet}</pre>
            <div className="text-[11px] text-dim/70">
              Пакет шлёт батчи на hub (или зеркалит в AnalyticsService). События появляются в этой воронке через несколько секунд.
            </div>
          </div>

          {/* open cloud */}
          <div className="flex flex-col gap-2 border-t border-edge/60 pt-3">
            <div className="flex items-center gap-2">
              <div className="text-[11px] uppercase tracking-wider text-dim/80">Open Cloud API key (официальная аналитика Roblox)</div>
              <Badge tone="warn">бета</Badge>
            </div>
            <div className="text-[11px] text-dim">
              Ключ хранится только локально и никуда не пересылается. Получи его на{' '}
              <a
                className="text-accent underline"
                href="https://create.roblox.com/dashboard/credentials?activeTab=ApiKeyTab"
                onClick={(e) => { e.preventDefault(); void window.nexus.openPath('https://create.roblox.com/dashboard/credentials?activeTab=ApiKeyTab').catch(() => undefined) }}
              >
                create.roblox.com → Open Cloud credentials
              </a>. Синхронизация метрик Open Cloud ещё в разработке — сейчас события идут через hub-ингест выше.
            </div>
            <div className="flex gap-2 items-center">
              <Input
                type="password"
                value={openCloudKey}
                onChange={(e) => setOpenCloudKey(e.target.value)}
                placeholder="OC-ключ (локально)"
                className="flex-1 font-mono !text-[12px]"
              />
              <Button
                variant="primary"
                onClick={async () => {
                  await window.nexus.settings.set('analytics.openCloudKey', openCloudKey)
                  setOpenCloudSaved(true)
                }}
              >Сохранить локально</Button>
              {openCloudSaved && <Badge tone="ok">сохранён</Badge>}
            </div>
          </div>
        </div>
      )}
    </Panel>
  )
}
