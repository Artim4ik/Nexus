import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Input, Spinner, Field, Select } from '../components/ui'
import type {
  AgentDiscoverInfo,
  SnapshotRecord,
  StudioConnection,
  FlokzyProject,
  FlokzyKnowledgeHit,
} from '@nexus/shared'
import type { FlokzyStatus, StudioPendingEdit } from '../../shared/ipc'
import { SkillsManager } from '../components/SkillsManager'

function FlokzyIntegrationPanel() {
  const [status, setStatus] = useState<FlokzyStatus | null>(null)
  const [loadingStatus, setLoadingStatus] = useState(false)
  const [projects, setProjects] = useState<FlokzyProject[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState<string>('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<FlokzyKnowledgeHit[]>([])
  const [searching, setSearching] = useState(false)
  const [searchAttempted, setSearchAttempted] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<{ imported: number; updated: number; pages: string[] } | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [showKeyInput, setShowKeyInput] = useState(false)
  const [savingKey, setSavingKey] = useState(false)
  const [keyNotice, setKeyNotice] = useState<string | null>(null)

  const probe = async () => {
    setLoadingStatus(true)
    try {
      const s = await window.nexus.flokzy.getStatus()
      setStatus(s)
      if (s.configured) {
        const p = await window.nexus.flokzy.listProjects().catch(() => [])
        setProjects(p)
        if (s.activeProject) {
          setSelectedProjectId(s.activeProject)
        } else if (p[0]?.id) {
          setSelectedProjectId(p[0].id)
        }
      } else {
        setProjects([])
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setStatus({ configured: false, whoami: null, activeProject: null, configSource: null, error: msg })
    } finally {
      setLoadingStatus(false)
    }
  }

  useEffect(() => {
    void probe()
  }, [])

  const handleAuthorizeBrowser = async () => {
    try {
      await window.nexus.flokzy.openAuthInBrowser()
    } catch (err) {
      console.error('Failed to open browser:', err)
    }
  }

  const handleSaveKey = async () => {
    if (!apiKeyInput.trim()) return
    setSavingKey(true)
    setKeyNotice(null)
    try {
      const res = await window.nexus.flokzy.saveApiKey(apiKeyInput.trim())
      setKeyNotice(`Key saved successfully! Authenticated as ${res.whoami.name || res.whoami.email}.`)
      setApiKeyInput('')
      setShowKeyInput(false)
      await probe()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setKeyNotice(`Failed to save key: ${msg}`)
    } finally {
      setSavingKey(false)
    }
  }

  const handleProjectSelect = async (projectId: string) => {
    setSelectedProjectId(projectId)
    await window.nexus.settings.set('flokzy.activeProject', projectId)
  }

  const handleSearch = async () => {
    if (!searchQuery.trim()) return
    setSearching(true)
    setSearchAttempted(true)
    try {
      const res = await window.nexus.flokzy.searchKnowledge(searchQuery.trim(), 5)
      setSearchResults(res)
    } catch (err) {
      console.error(err)
      setSearchResults([])
    } finally {
      setSearching(false)
    }
  }

  const handleSync = async () => {
    setSyncing(true)
    setSyncResult(null)
    setSyncError(null)
    try {
      const res = await window.nexus.flokzy.syncToSecondBrain({
        projectId: selectedProjectId || undefined,
      })
      setSyncResult(res)
    } catch (err: unknown) {
      setSyncError(err instanceof Error ? err.message : String(err))
    } finally {
      setSyncing(false)
    }
  }

  const statusTone = status?.configured ? 'ok' : status?.error ? 'bad' : 'dim'
  const statusLabel = status?.configured ? 'connected' : status?.error ? 'error' : 'not configured'

  return (
    <Panel
      title="Flokzy Integration (Durable Knowledge & Tasks)"
      actions={
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={() => void handleAuthorizeBrowser()} title="Open Flokzy Developer Settings in your browser to create or manage API keys">
            Authorize in Browser ↗
          </Button>
          <Button
            onClick={() => void handleSync()}
            disabled={!status?.configured || syncing}
          >
            {syncing ? <Spinner /> : 'Sync to Second Brain'}
          </Button>
          <Button variant="ghost" onClick={() => void probe()} disabled={loadingStatus}>
            {loadingStatus ? <Spinner /> : 'Re-probe'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {/* Status header */}
        <div className="flex items-center gap-3">
          <span className="text-[13px] font-medium">Connection Status:</span>
          <Badge tone={statusTone}>{statusLabel}</Badge>
          {status?.configSource && (
            <span className="text-[12px] text-dim font-mono">
              source: {status.configSource}
            </span>
          )}
          <div className="flex-1" />
          <Button
            variant="ghost"
            onClick={() => setShowKeyInput(!showKeyInput)}
            className="text-[12px]"
          >
            {showKeyInput ? 'Hide Key Input' : status?.configured ? 'Change API Key' : 'Enter API Key'}
          </Button>
        </div>

        {/* API Key Input Drawer */}
        {showKeyInput && (
          <div className="bg-panel2 p-3 rounded-lg flex flex-col gap-2 border border-border/40">
            <div className="text-[12px] font-medium text-text">
              Configure Flokzy API Key
            </div>
            <p className="text-[12px] text-dim">
              Click <strong>Authorize in Browser ↗</strong> to open your Flokzy account, create a key under <em>Settings → Developer</em>, and paste it below. Keys start with <code>flkzy_</code>.
            </p>
            <div className="flex gap-2">
              <Input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="Paste flkzy_... key here"
                className="flex-1 font-mono text-[12px]"
              />
              <Button
                variant="primary"
                onClick={() => void handleSaveKey()}
                disabled={savingKey || !apiKeyInput.trim()}
              >
                {savingKey ? <Spinner /> : 'Save Key'}
              </Button>
            </div>
            {keyNotice && (
              <div className={`text-[12px] ${keyNotice.includes('Failed') ? 'text-bad' : 'text-ok'}`}>
                {keyNotice}
              </div>
            )}
          </div>
        )}

        {status?.error && (
          <div className="text-bad/80 text-[12px] bg-panel2 p-2.5 rounded-lg font-mono">
            {status.error}
          </div>
        )}

        {/* User Identity Info */}
        {status?.whoami && (
          <div className="bg-panel2 rounded-lg p-3 flex flex-col gap-1.5 text-[12px]">
            <div className="font-semibold text-text text-[13px] mb-1">Authenticated Identity</div>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-dim">
              <div>
                <span className="text-text font-medium">Name: </span>
                {status.whoami.name || '—'}
              </div>
              <div>
                <span className="text-text font-medium">Email: </span>
                {status.whoami.email}
              </div>
              <div>
                <span className="text-text font-medium">Organization: </span>
                <span className="font-mono">{status.whoami.organizationId}</span>
              </div>
              <div>
                <span className="text-text font-medium">Key Name: </span>
                {status.whoami.apiKeyName || 'API Key'}
              </div>
            </div>
            {status.whoami.scopes && status.whoami.scopes.length > 0 && (
              <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                <span className="text-text font-medium">Scopes:</span>
                {status.whoami.scopes.map((scope) => (
                  <Badge key={scope} tone="accent">{scope}</Badge>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Projects dropdown / info */}
        {status?.configured && (
          <div className="flex flex-col gap-1.5">
            <Field label="Active Project">
              <Select
                value={selectedProjectId}
                onChange={(e) => void handleProjectSelect(e.target.value)}
                className="max-w-md"
              >
                <option value="">All Projects (Workspace Wide)</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.totalTasks} tasks)
                  </option>
                ))}
              </Select>
            </Field>
            {projects.length > 0 && (
              <div className="text-[12px] text-dim">
                Found {projects.length} project(s) in Flokzy workspace.
              </div>
            )}
          </div>
        )}

        {/* Sync feedback */}
        {syncResult && (
          <div className="text-ok text-[12px] bg-panel2 p-2.5 rounded-lg flex items-center justify-between">
            <span>
              Synced {syncResult.pages.length} pages to Second Brain ({syncResult.imported} new, {syncResult.updated} updated).
            </span>
            <button className="text-dim hover:text-text text-[11px]" onClick={() => setSyncResult(null)}>✕</button>
          </div>
        )}
        {syncError && (
          <div className="text-bad text-[12px] bg-panel2 p-2.5 rounded-lg flex items-center justify-between">
            <span>Sync failed: {syncError}</span>
            <button className="text-dim hover:text-text text-[11px]" onClick={() => setSyncError(null)}>✕</button>
          </div>
        )}

        {/* Knowledge Search Test */}
        {status?.configured && (
          <div className="border-t border-border/40 pt-3 flex flex-col gap-2">
            <div className="text-[13px] font-medium">Test Knowledge Search</div>
            <div className="flex gap-2">
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleSearch() }}
                placeholder="Search Flokzy knowledge pages (e.g. architecture, decisions)..."
                className="flex-1 font-mono text-[12px]"
              />
              <Button onClick={() => void handleSearch()} disabled={searching || !searchQuery.trim()}>
                {searching ? <Spinner /> : 'Search'}
              </Button>
            </div>

            {searchResults.length > 0 && (
              <ul className="flex flex-col gap-1.5 mt-1 bg-panel2 p-2.5 rounded-lg">
                {searchResults.map((hit) => (
                  <li key={hit.id} className="text-[12px] flex items-start justify-between gap-2 p-1.5 hover:bg-surface/40 rounded-md">
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-text">{hit.title}</span>
                        {hit.slug && <span className="text-[11px] font-mono text-dim">/{hit.slug}</span>}
                        {hit.tags.map((t) => <Badge key={t} tone="accent">{t}</Badge>)}
                      </div>
                      {hit.excerpt && <p className="text-dim text-[11px] line-clamp-2">{hit.excerpt}</p>}
                    </div>
                    <Button
                      variant="ghost"
                      className="text-[11px] shrink-0"
                      onClick={() => void window.nexus.flokzy.openPageInBrowser(hit.id)}
                      title="Open page in Flokzy web app"
                    >
                      Open ↗
                    </Button>
                  </li>
                ))}
              </ul>
            )}

            {searchAttempted && searchResults.length === 0 && !searching && (
              <div className="text-[12px] text-dim italic">No matching pages found in Flokzy.</div>
            )}
          </div>
        )}

        <p className="text-[12px] text-dim">
          Credentials are automatically loaded from <code>FLOKZY_API_KEY</code>, <code>~/.flokzy/mcp.env</code>, or <code>~/.claude.json</code>.
          Claude Code, Codex, and NEXUS subagents query Flokzy durable knowledge during task execution.
        </p>
      </div>
    </Panel>
  )
}

export function IntegrationsView() {
  const [agents, setAgents] = useState<AgentDiscoverInfo[]>([])
  const [studio, setStudio] = useState<StudioConnection | null>(null)
  const [snapshots, setSnapshots] = useState<SnapshotRecord[]>([])
  const [pendingEdits, setPendingEdits] = useState<StudioPendingEdit[]>([])
  const [rawLuau, setRawLuau] = useState<{ enabled: boolean; expiresAt: number }>({ enabled: false, expiresAt: 0 })
  const [reviewBusy, setReviewBusy] = useState(false)
  const [url, setUrl] = useState('http://127.0.0.1:43111/mcp')
  const [busy, setBusy] = useState(false)
  const [bridge, setBridge] = useState<{ path: string; exists: boolean } | null>(null)
  const [studioError, setStudioError] = useState('')

  const reload = () => {
    void window.nexus.agents.discover().then(setAgents)
    void window.nexus.studio.getStatus().then(setStudio)
    void window.nexus.studio.listSnapshots().then((s) => setSnapshots(s as never))
    void window.nexus.studio.listPendingEdits().then(setPendingEdits).catch(() => setPendingEdits([]))
    void window.nexus.studio.getRawLuauAccess().then(setRawLuau).catch(() => setRawLuau({ enabled: false, expiresAt: 0 }))
    void window.nexus.studio.bridgeInfo().then(setBridge)
  }
  useEffect(reload, [])

  const connect = async () => {
    setBusy(true)
    setStudioError('')
    try {
      setStudio(await window.nexus.studio.connect(url))
    } catch (error) {
      setStudioError(error instanceof Error ? error.message : String(error))
      const state = await window.nexus.studio.getStatus().catch(() => null)
      if (state) setStudio(state)
    } finally {
      setBusy(false)
    }
  }

  const applyPendingEdit = async (edit: StudioPendingEdit) => {
    setReviewBusy(true)
    setStudioError('')
    try {
      // Electron main always displays native confirmation for consequential
      // edits, even if the renderer or MCP supplies a forged approval flag.
      const result = await window.nexus.studio.applyEdit(edit.token)
      if (!result.applied) setStudioError(result.error ?? 'Studio edit was not applied.')
    } catch (error) {
      setStudioError(error instanceof Error ? error.message : String(error))
    } finally {
      setReviewBusy(false)
      reload()
    }
  }

  const changeRawLuauAccess = async (grant: boolean) => {
    setReviewBusy(true)
    try {
      const status = grant
        ? await window.nexus.studio.requestRawLuauAccess()
        : await window.nexus.studio.revokeRawLuauAccess()
      setRawLuau(status)
    } catch (error) {
      setStudioError(error instanceof Error ? error.message : String(error))
    } finally {
      setReviewBusy(false)
      reload()
    }
  }

  const connectStudioStdio = async () => {
    setBusy(true)
    setStudioError('')
    try {
      setStudio(await window.nexus.studio.connectStdio())
    } catch (error) {
      // Preserve the actual error state rather than silently dropping
      // the failed promise or pretending a present mcp.bat is connected.
      setStudioError(error instanceof Error ? error.message : String(error))
      const state = await window.nexus.studio.getStatus().catch(() => null)
      if (state) setStudio(state)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="view-stack">
      <Panel title="AI agents (native CLI integrations)">
        <ul className="flex flex-col gap-2">
          {agents.map((a) => (
            <li key={a.kind} className="bg-panel2 rounded-lg px-3 py-2.5 flex flex-col gap-1">
              <div className="flex items-center gap-3">
                <span className="text-[13px] font-medium">{a.label}</span>
                <Badge tone={a.installed ? 'ok' : 'bad'}>{a.installed ? (a.authenticated === undefined ? 'installed' : a.authenticated ? 'authenticated' : 'not signed in') : 'not found'}</Badge>
                {a.version && <span className="text-[12px] text-dim font-mono">{a.version}</span>}
                <div className="flex-1" />
                <Button variant="ghost" onClick={reload}>Re-probe</Button>
              </div>
              <div className="flex flex-wrap gap-1">
                {a.capabilities.map((c) => <Badge key={c} tone="accent">{c}</Badge>)}
              </div>
              {a.authHint && <div className="text-[12px] text-dim">{a.authHint}</div>}
              {a.notes.map((n, i) => <div key={i} className="text-[12px] text-dim">{n}</div>)}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[12px] text-dim">
          NEXUS drives agents through their official headless CLIs — no API keys, no model-provider accounts.
          Credentials stay inside each agent's own login on this machine.
        </p>
      </Panel>

      <FlokzyIntegrationPanel />

      <Panel title="Roblox Studio MCP">
        <div className="flex flex-col gap-3">
          {/* primary: the real stdio bridge */}
          <div className="flex gap-2 items-center flex-wrap">
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void connectStudioStdio()}
            >
              {busy ? <Spinner /> : 'Подключить Studio (мост Roblox)'}
            </Button>
            {bridge && (
              <span className="text-[12px] text-dim font-mono truncate max-w-[340px]" title={bridge.path}>
                мост: {bridge.path} {bridge.exists ? '✓' : '(файл не найден — запусти Studio с включённым MCP)'}
              </span>
            )}
            {studio?.transport && <Badge tone="accent">{studio.transport}</Badge>}
          </div>
          <details className="text-[12px] text-dim">
            <summary className="cursor-pointer hover:text-text">Альтернатива: HTTP-адрес MCP-сервера</summary>
            <div className="flex gap-2 items-center mt-2">
              <Input value={url} onChange={(e) => setUrl(e.target.value)} className="flex-1 font-mono !text-[12px]" />
              <Button onClick={() => void connect()} disabled={busy}>{busy ? <Spinner /> : 'Connect'}</Button>
            </div>
          </details>
          {studioError && <p role="alert" className="text-[12px] text-bad">{studioError}</p>}
          {studio?.state === 'connected' && (
            <div><Button onClick={() => void window.nexus.studio.disconnect().then(setStudio)}>Отключить</Button></div>
          )}
          {studio && (
            <div className="flex flex-col gap-1.5 text-[12px] text-dim">
              <div>State: <Badge tone={studio.state === 'connected' ? 'ok' : studio.state === 'error' ? 'bad' : 'dim'}>{studio.state}</Badge></div>
              {studio.lastError && <div className="text-bad/80 text-[12px]">{studio.lastError.slice(0, 260)}</div>}
              {studio.tools.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1">
                  {studio.tools.map((t) => <Badge key={t}>{t}</Badge>)}
                </div>
              )}
            </div>
          )}
          <div className="flex gap-2 items-center flex-wrap rounded-lg bg-panel2 p-3">
            <Badge tone={rawLuau.enabled ? 'bad' : 'dim'}>
              {rawLuau.enabled
                ? `Raw Luau access until ${new Date(rawLuau.expiresAt).toLocaleTimeString()}`
                : 'Raw Luau access disabled'}
            </Badge>
            <Button disabled={reviewBusy} variant={rawLuau.enabled ? 'danger' : 'ghost'}
              onClick={() => void changeRawLuauAccess(!rawLuau.enabled)}>
              {rawLuau.enabled ? 'Revoke raw Luau' : 'Allow raw Luau for 10 min'}
            </Button>
            <span className="text-[12px] text-dim">Native confirmation required. Raw Luau may modify or delete your Studio place.</span>
          </div>
          <p className="text-[12px] text-dim">
            Если handshake не проходит: открой игру в Roblox Studio → Assistant → … → Manage MCP Servers →
            Enable Studio as MCP server. Проверь зелёный индикатор подключений, затем повтори подключение.
            Если индикатора нет, перезапусти Studio и NEXUS и проверь, что порт 13469 не занят другой программой.
            Файл mcp.bat сам по себе не означает успешное подключение. NEXUS автоматически использует Windows-команду
            из раздела JSON Configuration (cmd.exe + mcp.bat); вставлять JSON в NEXUS не нужно.
            Все правки идут через safety-конвейер: снапшот → классификация → одобрение → применение → откат.
          </p>
        </div>
      </Panel>

      <Panel title={`Studio edits awaiting review (${pendingEdits.length})`}
        actions={<Button variant="ghost" onClick={reload}>Refresh</Button>}>
        <p className="mb-3 text-[12px] text-dim">
          Agent-generated consequential edits are staged here; they do not apply until you approve in the native NEXUS dialog.
          Inspect the operation targets before approving. Forbidden edits cannot be approved.
        </p>
        {pendingEdits.length === 0 ? (
          <Empty icon="⧉" title="No pending Studio edits" hint="MCP agents can stage changes for your review" />
        ) : (
          <ul className="flex flex-col gap-2">
            {pendingEdits.map(edit => (
              <li key={edit.token} className="bg-panel2 rounded-lg px-3 py-2.5 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Badge tone={edit.cls === 'consequential' ? 'bad' : 'dim'}>{edit.cls}</Badge>
                  <span className="text-[12px] text-dim">{edit.createdAt.slice(0, 19).replace('T', ' ')}</span>
                  <div className="flex-1" />
                  {edit.cls !== 'forbidden' && (
                    <Button variant="primary" disabled={reviewBusy || studio?.state !== 'connected'}
                      onClick={() => void applyPendingEdit(edit)}>Review &amp; Apply</Button>
                  )}
                </div>
                {edit.rationale && <div className="text-[12px]">{edit.rationale}</div>}
                <ul className="text-[12px] text-dim font-mono">
                  {edit.operations.map((op, index) => (
                    <li key={index}>{op.op}: {op.path}</li>
                  ))}
                </ul>
                {edit.reasons.length > 0 && <div className="text-[12px] text-dim">{edit.reasons.join('; ')}</div>}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <SkillsManager />

      <Panel title={`Edit snapshots (${snapshots.length})`} actions={<Button variant="ghost" onClick={reload}>Refresh</Button>}>
        {snapshots.length === 0 ? <Empty icon="⧉" title="No snapshots yet" hint="Snapshots are captured automatically before any consequential Studio edit" /> : (
          <ul className="flex flex-col gap-1.5">
            {snapshots.map((s) => (
              <li key={s.id} className="flex items-center gap-3 bg-panel2 rounded-lg px-3 py-2 text-[12px]">
                <span className="font-mono text-dim truncate flex-1">{s.id.slice(0, 8)} · {s.createdAt.slice(0, 19).replaceAll('T', ' ')}</span>
                <Badge>{s.entries.length} entries</Badge>
                <Badge tone={s.rolledBackAt ? 'dim' : s.applied ? 'ok' : 'dim'}>
                  {s.rolledBackAt ? 'already restored' : s.applied ? 'applied' : 'not applied'}
                </Badge>
                <Button variant="danger" disabled={!s.applied || Boolean(s.rolledBackAt)} onClick={async () => {
                  try {
                    const r = await window.nexus.studio.rollback(s.id)
                    alert(`Restored ${r.restored} script(s) from snapshot`)
                  } catch (e) { alert(String(e)) }
                }}>Rollback</Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}
