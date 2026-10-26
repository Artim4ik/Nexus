import { useEffect, useMemo, useState } from 'react'
import { Panel, Badge, Button, Empty, Input, Spinner } from '../components/ui'
import { CollabEditor } from '../components/CollabEditor'
import type { DocRow, HubState, FlokzyStatus } from '../../shared/ipc'

export function SecondBrainView() {
  const [docs, setDocs] = useState<DocRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [query, setQuery] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [syncingFlokzy, setSyncingFlokzy] = useState(false)
  const [syncNotice, setSyncNotice] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'all' | 'flokzy' | 'local'>('all')
  const [flokzyStatus, setFlokzyStatus] = useState<FlokzyStatus | null>(null)
  const [exportingToFlokzy, setExportingToFlokzy] = useState(false)

  const reload = () => void window.nexus.docs.list(null).then(setDocs)
  useEffect(() => {
    reload()
    void window.nexus.flokzy.getStatus().then(setFlokzyStatus).catch(() => null)
  }, [])

  const handleSyncFlokzy = async () => {
    setSyncingFlokzy(true)
    setSyncNotice(null)
    try {
      const res = await window.nexus.flokzy.syncToSecondBrain()
      reload()
      setSyncNotice(`Synced ${res.pages.length} Flokzy pages (${res.imported} imported, ${res.updated} updated)`)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setSyncNotice(`Sync failed: ${msg}`)
    } finally {
      setSyncingFlokzy(false)
    }
  }

  const handleAuthorizeBrowser = async () => {
    try {
      await window.nexus.flokzy.openAuthInBrowser()
    } catch (err) {
      console.error(err)
    }
  }

  const handleOpenInFlokzy = async (doc: DocRow) => {
    try {
      // Look for Page ID in markdown header
      const match = doc.body.match(/Page ID\*\*:\s*`([0-9a-f-]+)`/i)
      if (match && match[1]) {
        await window.nexus.flokzy.openPageInBrowser(match[1])
        return
      }
      // Or query by clean title
      const cleanTitle = doc.title.replace(/^\[Flokzy\]\s*/, '').trim()
      const hits = await window.nexus.flokzy.searchKnowledge(cleanTitle, 1)
      if (hits[0]?.id) {
        await window.nexus.flokzy.openPageInBrowser(hits[0].id)
      } else {
        await window.nexus.flokzy.openAuthInBrowser()
      }
    } catch (err) {
      console.error('Failed to open Flokzy page:', err)
    }
  }

  const handleExportToFlokzy = async (doc: DocRow) => {
    setExportingToFlokzy(true)
    setSyncNotice(null)
    try {
      const created = await window.nexus.flokzy.createKnowledgePage({
        title: doc.title,
        body: doc.body,
      })
      setSyncNotice(`Exported "${doc.title}" to Flokzy Knowledge!`)
      await reload()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setSyncNotice(`Export failed: ${msg}`)
    } finally {
      setExportingToFlokzy(false)
    }
  }

  const [hub, setHub] = useState<HubState | null>(null)
  const [hubUrl, setHubUrl] = useState<string | null>(null)
  const [collabUrl, setCollabUrl] = useState<string | null>(null)
  useEffect(() => {
    void window.nexus.hub.getState().then(setHub)
    void window.nexus.settings.get('hub.url').then(setHubUrl)
    void window.nexus.settings.get('hub.collabUrl').then(setCollabUrl)
  }, [activeId])

  const collabHub = useMemo(() => {
    if (!hub?.loggedIn || !hub.me || !hub.activeWorkspaceId) return null
    // explicit collab url wins (tests / non-default ports); else derive from
    // the stored REST url (http://host:8787 → ws://host:8788)
    const derived = hubUrl && hubUrl.startsWith('http')
      ? hubUrl.replace(/^http/, 'ws').replace(/:8787/, ':8788')
      : 'ws://127.0.0.1:8788'
    return {
      online: true,
      collabUrl: collabUrl ?? derived,
      token: hub.me.token,
      workspaceId: hub.activeWorkspaceId,
      userName: hub.me.user.displayName,
    }
  }, [hub, hubUrl, collabUrl])

  const active = docs.find((d) => d.id === activeId) ?? null

  const flokzyDocs = useMemo(() => docs.filter((d) => d.title.startsWith('[Flokzy]')), [docs])
  const localDocs = useMemo(() => docs.filter((d) => !d.title.startsWith('[Flokzy]')), [docs])
  const visibleDocs = useMemo(() => {
    if (activeTab === 'flokzy') return flokzyDocs
    if (activeTab === 'local') return localDocs
    return docs
  }, [activeTab, docs, flokzyDocs, localDocs])

  useEffect(() => {
    if (active) {
      setTitle(active.title)
      setBody(active.body)
      setDirty(false)
    }
  }, [activeId])

  const create = async (kind: DocRow['kind']) => {
    const row = await window.nexus.docs.create({ title: kind === 'kanban' ? 'New board' : 'Untitled', kind, projectId: null, parentId: null })
    reload()
    setActiveId(row.id)
  }

  const save = async () => {
    if (!activeId) return
    setSaving(true)
    try {
      await window.nexus.docs.save(activeId, { title, body })
      setDirty(false)
      reload()
    } finally {
      setSaving(false)
    }
  }

  const results = useMemo(() => {
    if (query.trim().length < 2) return null
    return docs.filter((d) => d.body.toLowerCase().includes(query.toLowerCase()) || d.title.toLowerCase().includes(query.toLowerCase()))
  }, [query, docs])

  const wikilinks = useMemo(() => {
    const re = /\[\[([^\]]+)\]\]/g
    const out: string[] = []
    let m: RegExpExecArray | null
    while ((m = re.exec(body)) !== null) out.push(m[1]!)
    return out
  }, [body])

  return (
    <div className="split-view split-view-compact">
      <div className="flex flex-col gap-4">
        <Panel
          title="Knowledge base"
          actions={
            <div className="flex items-center gap-1.5">
              <Button
                variant="primary"
                onClick={() => void handleAuthorizeBrowser()}
                title="Authorize in browser (Flokzy Developer Settings)"
              >
                Authorize ↗
              </Button>
              <Button
                variant="ghost"
                onClick={() => void handleSyncFlokzy()}
                disabled={syncingFlokzy || !flokzyStatus?.configured}
                title="Sync durable knowledge pages from Flokzy"
              >
                {syncingFlokzy ? <Spinner /> : 'Sync Flokzy'}
              </Button>
            </div>
          }
        >
          <div className="flex gap-1.5">
            <Button onClick={() => void create('document')}>+ Doc</Button>
            <Button onClick={() => void create('kanban')}>+ Board</Button>
          </div>
          {syncNotice && (
            <div className="mt-2.5 text-[12px] text-dim bg-panel2 px-2.5 py-1.5 rounded-md flex items-center justify-between">
              <span>{syncNotice}</span>
              <button
                className="text-dim hover:text-text text-[11px] ml-2"
                onClick={() => setSyncNotice(null)}
              >
                ✕
              </button>
            </div>
          )}
        </Panel>
        <Panel title={`Pages (${docs.length})`}>
          <div className="flex items-center gap-1 mb-2 text-[12px] bg-panel2 p-0.5 rounded-lg">
            <button
              className={`flex-1 py-1 px-2 rounded-md transition-colors ${activeTab === 'all' ? 'bg-surface font-medium text-text' : 'text-dim hover:text-text'}`}
              onClick={() => setActiveTab('all')}
            >
              All ({docs.length})
            </button>
            <button
              className={`flex-1 py-1 px-2 rounded-md transition-colors ${activeTab === 'flokzy' ? 'bg-surface font-medium text-text' : 'text-dim hover:text-text'}`}
              onClick={() => setActiveTab('flokzy')}
            >
              Flokzy ({flokzyDocs.length})
            </button>
            <button
              className={`flex-1 py-1 px-2 rounded-md transition-colors ${activeTab === 'local' ? 'bg-surface font-medium text-text' : 'text-dim hover:text-text'}`}
              onClick={() => setActiveTab('local')}
            >
              Local ({localDocs.length})
            </button>
          </div>
          {visibleDocs.length === 0 ? <Empty icon="✦" title="No pages in this view" /> : (
            <ul className="flex flex-col gap-1">
              {visibleDocs.map((d) => {
                const isFlokzy = d.title.startsWith('[Flokzy]')
                const displayTitle = isFlokzy ? d.title.replace(/^\[Flokzy\]\s*/, '') : d.title
                return (
                  <li key={d.id} className="flex items-center gap-1">
                    <button
                      onClick={() => setActiveId(d.id)}
                      className={`flex-1 flex items-center justify-between text-left px-3 py-1.5 rounded-lg text-[13px] truncate ${activeId === d.id ? 'bg-accent/15 text-accent' : 'hover:bg-panel2 text-dim'}`}
                    >
                      <span className="truncate">{d.kind === 'kanban' ? '▦ ' : ''}{displayTitle}</span>
                      {isFlokzy && <span className="shrink-0 ml-1"><Badge tone="accent">Flokzy</Badge></span>}
                    </button>
                    <button className="text-dim hover:text-bad px-1" onClick={() => void window.nexus.docs.remove(d.id).then(() => { reload(); if (activeId === d.id) setActiveId(null) })}>✕</button>
                  </li>
                )
              })}
            </ul>
          )}
        </Panel>
        <Panel title="Search">
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="full-text search…" />
          {results && (
            <ul className="mt-2 flex flex-col gap-1">
              {results.map((d) => (
                <li key={d.id}>
                  <button className="text-[12px] text-dim hover:text-text text-left" onClick={() => setActiveId(d.id)}>{d.title}</button>
                </li>
              ))}
              {results.length === 0 && <li className="text-[12px] text-dim">no matches</li>}
            </ul>
          )}
        </Panel>
      </div>

      <Panel
        title={active ? 'Editing' : 'Document'}
        actions={
          active && (
            <div className="flex items-center gap-1.5">
              {active.title.startsWith('[Flokzy]') ? (
                <Button
                  variant="ghost"
                  onClick={() => void handleOpenInFlokzy(active)}
                  title="Open original page in Flokzy web app"
                >
                  Open in Flokzy ↗
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  onClick={() => void handleExportToFlokzy(active)}
                  disabled={exportingToFlokzy || !flokzyStatus?.configured}
                  title="Publish this local doc to Flokzy Knowledge"
                >
                  {exportingToFlokzy ? <Spinner /> : 'Export to Flokzy ☁'}
                </Button>
              )}
              {dirty && <Badge tone="warn">unsaved</Badge>}
              <Button variant="primary" onClick={() => void save()} disabled={!dirty || saving}>{saving ? <Spinner /> : 'Save'}</Button>
            </div>
          )
        }
      >
        {!active ? (
          <Empty icon="✦" title="Select or create a page" hint="Markdown with [[wikilinks]] and backlinks; real-time multiplayer when the hub is online" />
        ) : (
          <div className="flex flex-col gap-3">
            <Input id="doc-title" value={title} onChange={(e) => { setTitle(e.target.value); setDirty(true) }} className="!text-lg !bg-transparent  font-semibold" />
            {active.kind === 'document' && collabHub ? (
              <CollabEditor
                key={active.id}
                // Cross-machine doc identity: the slug of the title converges
                // on both machines (local uuids never would).
                docId={`doc:${active.title.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 80) || active.id}`}
                initialMarkdown={body}
                hub={collabHub}
                onLocalBackup={(text) => {
                  setBody(text)
                  void window.nexus.docs.save(active.id, { title, body: text })
                }}
              />
            ) : (
              <textarea
                value={body}
                onChange={(e) => { setBody(e.target.value); setDirty(true) }}
                rows={18}
                className="font-mono text-[13px] leading-relaxed"
                placeholder={'# Title\n\nWrite markdown. Link with [[Other Page]].'}
              />
            )}
            <div className="flex flex-wrap gap-1.5">
              {wikilinks.map((l) => <Badge key={l} tone="accent">[[{l}]]</Badge>)}
            </div>
          </div>
        )}
      </Panel>
    </div>
  )
}
