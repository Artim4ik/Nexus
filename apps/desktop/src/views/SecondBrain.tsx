import { useEffect, useMemo, useState } from 'react'
import { Panel, Badge, Button, Empty, Input, Spinner } from '../components/ui'
import { CollabEditor } from '../components/CollabEditor'
import type { DocRow, HubState } from '../../shared/ipc'

export function SecondBrainView() {
  const [docs, setDocs] = useState<DocRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [query, setQuery] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  const reload = () => void window.nexus.docs.list(null).then(setDocs)
  useEffect(reload, [])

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
    <div className="grid grid-cols-[280px_1fr] gap-4 max-w-6xl">
      <div className="flex flex-col gap-4">
        <Panel title="Knowledge base">
          <div className="flex gap-1.5">
            <Button onClick={() => void create('document')}>+ Doc</Button>
            <Button onClick={() => void create('kanban')}>+ Board</Button>
          </div>
        </Panel>
        <Panel title={`Pages (${docs.length})`}>
          {docs.length === 0 ? <Empty icon="✦" title="Empty brain" /> : (
            <ul className="flex flex-col gap-1">
              {docs.map((d) => (
                <li key={d.id} className="flex items-center gap-1">
                  <button
                    onClick={() => setActiveId(d.id)}
                    className={`flex-1 text-left px-3 py-1.5 rounded-lg text-[13px] truncate ${activeId === d.id ? 'bg-accent/15 text-accent' : 'hover:bg-panel2 text-dim'}`}
                  >
                    {d.kind === 'kanban' ? '▦ ' : ''}{d.title}
                  </button>
                  <button className="text-dim hover:text-bad px-1" onClick={() => void window.nexus.docs.remove(d.id).then(() => { reload(); if (activeId === d.id) setActiveId(null) })}>✕</button>
                </li>
              ))}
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
            <>
              {dirty && <Badge tone="warn">unsaved</Badge>}
              <Button variant="primary" onClick={() => void save()} disabled={!dirty || saving}>{saving ? <Spinner /> : 'Save'}</Button>
            </>
          )
        }
      >
        {!active ? (
          <Empty icon="✦" title="Select or create a page" hint="Markdown with [[wikilinks]] and backlinks; real-time multiplayer when the hub is online" />
        ) : (
          <div className="flex flex-col gap-3">
            <Input id="doc-title" value={title} onChange={(e) => { setTitle(e.target.value); setDirty(true) }} className="!text-lg !bg-transparent !border-0 font-semibold" />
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
