/**
 * Roblox Analytics Setup & Authorization Panel.
 *
 * Supports:
 * - Roblox OAuth 2.0 PKCE browser login (Creator Dashboard scopes)
 * - Universe ID selection for Open Cloud queries
 * - Open Cloud API Key fallback
 * - Self-hosted ingestion endpoint & workspace ingest key
 * - Luau bootstrap snippet for in-game telemetry
 */
import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Input, Spinner } from '../components/ui'
import type { RobloxAuthStatus } from '@nexus/shared'

export function AnalyticsSetupPanel({ onAuthChange }: { onAuthChange?: () => void }) {
  const [hubUrl, setHubUrl] = useState<string | null>(null)
  const [ingestKey, setIngestKey] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [revealed, setRevealed] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [gameId, setGameId] = useState('')
  const [openCloudKey, setOpenCloudKey] = useState('')
  const [openCloudSaved, setOpenCloudSaved] = useState(false)
  const [openCloudError, setOpenCloudError] = useState('')
  const [notLoggedIn, setNotLoggedIn] = useState(false)
  const [robloxAuth, setRobloxAuth] = useState<RobloxAuthStatus | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientError, setOauthClientError] = useState('')
  const [oauthSaved, setOauthSaved] = useState(false)

  const reloadAuth = async () => {
    try {
      const status = await window.nexus.roblox.getAuthStatus()
      setRobloxAuth(status)
      setOpenCloudSaved(status.authenticated && status.authMethod === 'api-key')
      if (status.activeUniverseId) {
        setGameId(status.activeUniverseId)
      }
    } catch {
      // ignore
    }
  }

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
      const savedGameId = (await window.nexus.settings.get('analytics.gameId')) ?? ''
      setGameId(savedGameId)
      // Never retrieve a previously saved Open Cloud API key through renderer settings.
      // The encrypted desktop vault is the only credential store.
      await reloadAuth()
      setOauthClientId((await window.nexus.settings.get('analytics.oauthClientId')) ?? '')
      setLoading(false)
    })()
  }, [])

  const saveOauthClientId = async () => {
    const id = oauthClientId.trim()
    if (id && !/^[0-9]{10,40}$/.test(id)) {
      setOauthClientError('Roblox OAuth Client ID must be 10–40 digits.')
      return
    }
    try {
      await window.nexus.settings.set('analytics.oauthClientId', id)
      setOauthClientError('')
      setOauthSaved(true)
    } catch (error) {
      setOauthClientError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleRobloxLogin = async () => {
    const id = oauthClientId.trim()
    if (id && !/^[0-9]{10,40}$/.test(id)) {
      setOauthClientError('Roblox OAuth Client ID must be 10–40 digits.')
      return
    }
    setLoggingIn(true)
    setOauthClientError('')
    try {
      // Save first so Connect cannot silently reuse a stale Client ID.
      await window.nexus.settings.set('analytics.oauthClientId', id)
      setOauthSaved(true)
      await window.nexus.roblox.login()
      await reloadAuth()
      onAuthChange?.()
    } catch (err: unknown) {
      setOauthClientError(`Roblox login failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLoggingIn(false)
    }
  }

  const handleRobloxLogout = async () => {
    setOauthClientError('')
    try {
      await window.nexus.roblox.logout()
      await reloadAuth()
      onAuthChange?.()
    } catch (error) {
      setOauthClientError(`Roblox disconnect failed; encrypted credentials may still be saved: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const handleSaveGameId = async (id: string) => {
    setGameId(id)
    await Promise.all([
      window.nexus.settings.set('analytics.gameId', id),
      window.nexus.roblox.setActiveUniverse(id),
    ])
    onAuthChange?.()
  }

  const handleSaveApiKey = async () => {
    if (!openCloudKey.trim()) {
      setOpenCloudError('Enter a newly generated Open Cloud API key.')
      return
    }
    setOpenCloudError('')
    try {
      await window.nexus.roblox.setApiKey(openCloudKey.trim())
      setOpenCloudKey('')
      await reloadAuth()
      setOpenCloudSaved(true)
      onAuthChange?.()
    } catch (error) {
      setOpenCloudError(error instanceof Error ? error.message : String(error))
    }
  }

  const ingestUrl = hubUrl ?? 'http://127.0.0.1:8787'
  const keyShown = revealed ? (ingestKey ?? '') : (ingestKey ? `${ingestKey.slice(0, 8)}…${ingestKey.slice(-4)}` : '')

  const copy = async (label: string, text: string): Promise<void> => {
    await navigator.clipboard.writeText(text)
    setCopied(label)
    setTimeout(() => setCopied(null), 1600)
  }

  const luauSnippet = [
    '-- Place NEXUS Telemetry in ReplicatedStorage.Packages.NexusTelemetry',
    'local ReplicatedStorage = game:GetService("ReplicatedStorage")',
    'local Telemetry = require(ReplicatedStorage.Packages.NexusTelemetry)',
    '',
    'Telemetry.init({',
    `\tgameId = "${gameId || 'YOUR-UNIVERSE-ID'}",`,
    `\tingestUrl = "${ingestUrl}",`,
    `\tingestKey = "${ingestKey ?? 'PASTE-INGEST-KEY'}",`,
    '\thttpIngestion = true, -- Shipped to NEXUS Hub and mirrored to Open Cloud',
    '})',
    '',
    '-- Example gameplay events (Server):',
    'game:GetService("Players").PlayerAdded:Connect(function(player)',
    '\tTelemetry.sessionStart(player)',
    'end)',
    '-- Telemetry.tutorialStep(player, 4)',
    '-- Telemetry.track(player, "first_throw", { distance = 42 })',
    '',
  ].join('\n')

  if (loading) {
    return <Panel title="Roblox Analytics Integration"><Spinner /></Panel>
  }

  return (
    <Panel title="Roblox Analytics & Creator Dashboard Integration">
      <div className="flex flex-col gap-6">

        {/* 1. Official Roblox OAuth 2.0 PKCE */}
        <div className="flex flex-col gap-3 p-4 bg-panel2/60 rounded-xl border border-line">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-text">Roblox Account Login (OAuth 2.0 PKCE)</span>
              <Badge tone="ok">Official Open Cloud</Badge>
              <Badge tone="warn">BETA</Badge>
            </div>
            {robloxAuth?.authenticated && (
              <Badge tone={robloxAuth.authMethod === 'oauth' ? 'ok' : 'accent'}>
                {robloxAuth.authMethod === 'oauth' ? 'OAuth 2.0 Connected' : 'API Key Mode'}
              </Badge>
            )}
          </div>

          <p className="text-[12px] text-dim leading-relaxed">
            Connect your Roblox Creator account to ingest official metrics: retention curves (D1/D7/D30), DAU/MAU stickiness,
            monetization conversion, Discover funnels, and RAQI error logs. Scopes: <code className="text-accent text-[11px]">universe.analytics:read</code> and alerts.
          </p>

          <div className="flex flex-col gap-2 bg-bg/60 rounded-lg border border-line p-3">
            <label className="text-[12px] font-medium text-text" htmlFor="roblox-oauth-client-id">
              Registered Roblox OAuth Client ID (required unless configured in environment)
            </label>
            <div className="flex gap-2">
              <Input id="roblox-oauth-client-id" value={oauthClientId}
                onChange={event => { setOauthClientId(event.target.value); setOauthSaved(false) }}
                placeholder="Your registered numeric OAuth Client ID"
                className="font-mono flex-1" />
              <Button onClick={() => void saveOauthClientId()}>Save Client ID</Button>
            </div>
            <p className="text-[11px] text-dim">
              In Roblox Creator Dashboard, create an OAuth app and select only permissions
              actually available for that app, including the requested read-only scopes when supported. Register this exact redirect:
              <code className="block break-all">http://127.0.0.1:54321/oauth/roblox/callback</code>
              Use the registered Client ID here. This is a public identifier, not a password or client secret.
              An application-not-found error means this Client ID does not identify an available registered OAuth app. NEXUS does not ship a shared Roblox OAuth Client ID. For Analytics Query APIs, an Open Cloud API key with universe.analytics:read may be required.
            </p>
            {oauthSaved && <span className="text-[11px] text-ok">Saved. The next Roblox login will use this Client ID.</span>}
            {oauthClientError && <p role="alert" className="text-[12px] text-bad">{oauthClientError}</p>}
          </div>

          {robloxAuth?.authenticated && robloxAuth.user ? (
            <div className="flex items-center justify-between bg-bg/80 p-3 rounded-lg border border-line/60">
              <div className="flex items-center gap-3">
                {robloxAuth.user.pictureUrl ? (
                  <img src={robloxAuth.user.pictureUrl} alt="Roblox Avatar" className="w-9 h-9 rounded-full border border-line" />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-accent/20 flex items-center justify-center font-bold text-accent">R</div>
                )}
                <div>
                  <div className="text-[13px] font-medium text-text">
                    {robloxAuth.user.preferredUsername || robloxAuth.user.name || 'Roblox Creator'}
                  </div>
                  <div className="text-[11px] text-dim">
                    User ID: {robloxAuth.user.sub} {robloxAuth.user.nickname ? `(${robloxAuth.user.nickname})` : ''}
                  </div>
                </div>
              </div>
              <Button variant="ghost" onClick={() => void handleRobloxLogout()}>Disconnect</Button>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <Button
                variant="primary"
                disabled={loggingIn}
                onClick={() => void handleRobloxLogin()}
              >
                {loggingIn ? <Spinner /> : 'Connect Roblox Account in Browser ↗'}
              </Button>
              <span className="text-[12px] text-dim">Local loopback authorization on port 54321</span>
            </div>
          )}

          {/* Universe ID Target */}
          <div className="flex flex-col gap-1.5 pt-2">
            <div className="text-[12px] uppercase tracking-wider text-dim">Active Universe ID</div>
            <div className="flex gap-2 items-center">
              <Input
                value={gameId}
                onChange={(e) => void handleSaveGameId(e.target.value)}
                placeholder="UniverseId (e.g. 1234567890)"
                className="max-w-md font-mono !text-[12px]"
              />
              <span className="text-[11px] text-dim">Found in create.roblox.com URL for your experience</span>
            </div>
          </div>
        </div>

        {/* 2. Fallback: Open Cloud API Key */}
        <div className="flex flex-col gap-2 p-3 bg-panel2/30 rounded-lg border border-line/50">
          <div className="flex items-center gap-2">
            <span className="text-[12px] font-medium text-dim">Alternative: Open Cloud API Key (Local-Only Fallback)</span>
            <Badge tone="accent">x-api-key</Badge>
          </div>
          <div className="flex gap-2 items-center">
            <Input
              type="password"
              value={openCloudKey}
              onChange={(e) => setOpenCloudKey(e.target.value)}
              placeholder="Paste Roblox Open Cloud API Key"
              className="flex-1 font-mono !text-[12px]"
            />
            <Button
              variant="default"
              onClick={() => void handleSaveApiKey()}
            >Save API Key</Button>
            {openCloudSaved && <Badge tone="ok">saved securely</Badge>}
          </div>
          <p className="text-[11px] text-dim">Use a fresh, restricted key. NEXUS keeps it in the OS-encrypted desktop vault, not in regular settings or browser URLs.</p>
          {openCloudError && <p role="alert" className="text-[12px] text-bad">{openCloudError}</p>}
        </div>

        {/* 3. In-Game Telemetry Luau Bootstrap */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <div className="text-[12px] uppercase tracking-wider text-dim">In-Game Telemetry Bootstrap (Luau)</div>
            <Button onClick={() => void copy('luau', luauSnippet)}>
              {copied === 'luau' ? '✓ Copied' : 'Copy Luau Snippet'}
            </Button>
          </div>
          <pre className="font-mono text-[12px] leading-relaxed bg-bg rounded-xl p-3 overflow-x-auto max-h-56 border border-line/60">
            {luauSnippet}
          </pre>
          <div className="text-[12px] text-dim">
            Batches game events to your Hub workspace and mirrors to Roblox AnalyticsService for Open Cloud dimensions.
          </div>
        </div>

        {/* 4. Workspace Ingestion Endpoint */}
        {!notLoggedIn && (
          <div className="flex flex-col gap-2 pt-2 border-t border-line/40">
            <div className="text-[12px] uppercase tracking-wider text-dim">Hub Ingestion Endpoint (POST /api/telemetry/batch)</div>
            <div className="flex gap-2 items-center">
              <code className="flex-1 font-mono text-[12px] bg-panel2 rounded-lg px-3 py-2 truncate border border-line">
                {ingestUrl}/api/telemetry/batch
              </code>
              <Button onClick={() => void copy('url', `${ingestUrl}/api/telemetry/batch`)}>
                {copied === 'url' ? '✓' : 'Copy'}
              </Button>
            </div>

            <div className="text-[12px] uppercase tracking-wider text-dim mt-1">Workspace Ingest Key</div>
            <div className="flex gap-2 items-center">
              <code className="flex-1 font-mono text-[12px] bg-panel2 rounded-lg px-3 py-2 truncate border border-line">
                {ingestKey ? keyShown : 'Unavailable (requires workspace owner)'}
              </code>
              {ingestKey && (
                <>
                  <Button variant="ghost" onClick={() => setRevealed((v) => !v)}>{revealed ? 'Hide' : 'Show'}</Button>
                  <Button onClick={() => void copy('key', ingestKey)}>{copied === 'key' ? '✓' : 'Copy'}</Button>
                  <Button
                    variant="danger"
                    onClick={async () => {
                      if (!confirm('Regenerate ingest key? Previous key will stop working immediately.')) return
                      const next = await window.nexus.hub.regenerateIngestKey()
                      if (next) { setIngestKey(next); setRevealed(true) }
                    }}
                  >Rotate</Button>
                </>
              )}
            </div>
          </div>
        )}

      </div>
    </Panel>
  )
}
