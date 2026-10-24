/**
 * Multiplayer document editor for the Second Brain.
 *
 * - Hocuspocus WebSocket (hub collab port) with JWT auth, document scoped
 *   per workspace: ws:{workspaceId}:{docId}
 * - y-indexeddb offline cache: edits survive restarts and sync on reconnect
 * - Tiptap rich text with shared undo history; plain-textarea fallback when
 *   the hub is unreachable (local persistence via docs.save keeps working)
 * - Presence: awareness peer names rendered as chips
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Collaboration from '@tiptap/extension-collaboration'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import { Badge, Spinner } from './ui'

export type CollabStatus = 'local' | 'connecting' | 'synced' | 'offline'

export interface CollabEditorProps {
  docId: string
  /** markdown body from the local sqlite row (bootstrap for empty docs) */
  initialMarkdown: string
  hub: { online: boolean; collabUrl: string; token: string; workspaceId: string; userName: string }
  onLocalBackup: (text: string) => void
}

/** Minimal markdown → HTML for first-sync bootstrap (headings/bold/italics/code/lists). */
export function mdToHtml(md: string): string {
  const esc = (s: string): string => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const lines = esc(md).split('\n')
  const out: string[] = []
  let inList = false
  const closeList = (): void => {
    if (inList) {
      out.push('</ul>')
      inList = false
    }
  }
  for (const raw of lines) {
    const line = raw ?? ''
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (h) {
      closeList()
      out.push(`<h${h[1]!.length}>${h[2]}</h${h[1]!.length}>`)
      continue
    }
    if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) {
        out.push('<ul>')
        inList = true
      }
      out.push(`<li>${line.replace(/^\s*[-*]\s+/, '')}</li>`)
      continue
    }
    closeList()
    if (line.trim() === '') continue
    let html = line
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|\W)\*([^*]+)\*/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[\[([^\]]+)\]\]/g, '<span data-wikilink="$1">[[$1]]</span>')
    out.push(`<p>${html}</p>`)
  }
  closeList()
  return out.join('')
}

export function EditorToText(html: string): string {
  const div = document.createElement('div')
  div.innerHTML = html
  return div.textContent ?? ''
}

export function collabDocName(workspaceId: string, docId: string): string {
  return `ws:${workspaceId}:${docId}`
}

export function CollabEditor({ docId, initialMarkdown, hub, onLocalBackup }: CollabEditorProps) {
  const [status, setStatus] = useState<CollabStatus>('connecting')
  const [peers, setPeers] = useState<string[]>([])
  const [saveHint, setSaveHint] = useState('')
  const backupTimer = useRef<number | null>(null)

  const ydoc = useMemo(() => new Y.Doc(), [docId])

  const provider = useMemo(() => {
    if (!hub.online) return null
    return new HocuspocusProvider({
      url: hub.collabUrl,
      name: collabDocName(hub.workspaceId, docId),
      document: ydoc,
      token: hub.token,
      onStatus: ({ status: s }: { status: string }) => {
        setStatus(s === 'connected' ? 'synced' : s === 'connecting' ? 'connecting' : 'offline')
      },
    })
  }, [docId, hub.online, hub.collabUrl, hub.token, hub.workspaceId, ydoc])

  // offline cache + bootstrap from local markdown when the shared doc is empty
  useEffect(() => {
    const idb = new IndexeddbPersistence(`nexus-doc-${docId}`, ydoc)
    void idb.whenSynced.then(() => {
      const text = ydoc.getText('bootstrap').toString()
      void text
      const fragmentEmpty = ydoc.getXmlFragment('default').length === 0 && !provider?.document
      if (fragmentEmpty && initialMarkdown.trim()) {
        // Only seed when both the local cache and the server copy are empty.
        const yFragment = ydoc.getXmlFragment('default')
        if (yFragment.length === 0 && idb.loaded && ydoc.getText('seeded').length === 0) {
          ydoc.getText('seeded').insert(0, '1')
          const proxy = document.createElement('div')
          proxy.innerHTML = mdToHtml(initialMarkdown)
          const { DOMParser } = require('@tiptap/pm/model') as typeof import('@tiptap/pm/model')
          void DOMParser
          // seed via editor below (after mount) using commands.setContent on empty doc
          window.dispatchEvent(new CustomEvent('nexus:seed-doc', { detail: initialMarkdown }))
        }
      }
    })
    return () => { void idb.destroy() }
  }, [docId, ydoc, initialMarkdown, provider])

  // presence
  useEffect(() => {
    if (!provider) return
    provider.setAwarenessField('user', { name: hub.userName, color: '#6f7dff' })
    const onChange = (): void => {
      const names: string[] = []
      provider.awareness.getStates().forEach((state: Record<string, unknown>) => {
        const u = state['user'] as { name?: string } | undefined
        if (u?.name && u.name !== hub.userName && !names.includes(u.name)) names.push(u.name)
      })
      setPeers(names)
    }
    provider.awareness.on('change', onChange)
    return () => { provider.awareness.off('change', onChange) }
  }, [provider, hub.userName])

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({ history: false }),
        Collaboration.configure({ document: ydoc }),
      ],
      editorProps: {
        attributes: { class: 'prose-nexus outline-none min-h-[420px] leading-relaxed' },
      },
      onUpdate: ({ editor: e }) => {
        // debounced local backup (crash safety even without the hub)
        if (backupTimer.current) window.clearTimeout(backupTimer.current)
        backupTimer.current = window.setTimeout(() => {
          onLocalBackup(e.state.doc.textContent)
          setSaveHint(`сохранено ${new Date().toLocaleTimeString()}`)
        }, 1500)
      },
    },
    [ydoc],
  )

  // seed empty shared doc from local markdown
  useEffect(() => {
    const seed = (ev: Event): void => {
      const md = (ev as CustomEvent<string>).detail
      if (editor && editor.state.doc.textContent.trim() === '' && md.trim()) {
        editor.commands.setContent(mdToHtml(md))
      }
    }
    window.addEventListener('nexus:seed-doc', seed)
    return () => window.removeEventListener('nexus:seed-doc', seed)
  }, [editor])

  useEffect(() => () => { void provider?.destroy(); ydoc.destroy() }, [provider, ydoc])

  if (!hub.online) {
    return (
      <div className="flex flex-col gap-2">
        <Badge tone="dim">локальный режим — hub офлайн</Badge>
        <textarea
          className="font-mono text-[13px] leading-relaxed min-h-[420px]"
          defaultValue={initialMarkdown}
          onChange={(e) => onLocalBackup(e.target.value)}
          placeholder="Markdown с [[wikilinks]]. Подключи hub для совместного редактирования."
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        {status === 'synced' && <Badge tone="ok">● синхронизировано</Badge>}
        {status === 'connecting' && <Badge tone="accent"><Spinner /> подключение…</Badge>}
        {status === 'offline' && <Badge tone="warn">оффлайн — правки кэшируются</Badge>}
        {peers.map((p) => <Badge key={p} tone="accent">{p} здесь</Badge>)}
        {saveHint && <span className="text-[11px] text-dim/60 ml-auto">{saveHint}</span>}
      </div>
      <div className="rounded-2xl border border-edge bg-panel2/50 px-4 py-3">
        <EditorContent editor={editor} />
      </div>
    </div>
  )
}
