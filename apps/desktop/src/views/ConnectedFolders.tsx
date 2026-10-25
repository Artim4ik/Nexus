import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Input, Select, Empty, Spinner, StatCard } from '../components/ui'
import type { ProjectRow } from '../../shared/ipc'
import type { KnowledgeFolder, KnowledgeHit, KnowledgeStatus, McpHealth, SyncPolicy } from '../../shared/knowledge-ipc'

const POLICY_LABEL: Record<SyncPolicy, string> = {
  local: 'Local only',
  'shared-metadata': 'Shared metadata',
  'shared-knowledge': 'Shared extracted knowledge',
  'shared-files': 'Shared selected files',
}
const STATUS_TONE = { idle: 'ok', indexing: 'accent', paused: 'warn', error: 'bad' } as const

export function ConnectedFoldersView() {
  const k = window.nexus.knowledge
  const [folders, setFolders] = useState<KnowledgeFolder[]>([])
  const [status, setStatus] = useState<KnowledgeStatus | null>(null)
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [mcp, setMcp] = useState<McpHealth | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<KnowledgeHit[] | null>(null)
  const [preview, setPreview] = useState<{ title: string; content: string; line?: number } | null>(null)
  const [problems, setProblems] = useState<Record<string, Array<{ rel_path: string; status: string; error: string | null }>>>({})
  const [error, setError] = useState<string | null>(null)

  const reload = () => {
    void k.listFolders().then(setFolders)
    void k.status().then(setStatus)
  }
  useEffect(() => {
    reload()
    void window.nexus.projects.list().then(setProjects)
    void k.mcpHealth().then(setMcp)
    const offP = k.onProgress(() => reload())
    const offM = k.onMcp(setMcp)
    const t = setInterval(reload, 4000) // folders flip to "indexing" from the main process
    return () => { offP(); offM(); clearInterval(t) }
  }, [])

  const run = async (fn: () => Promise<unknown>) => {
    setError(null)
    try { await fn() } catch (e) { setError(String(e instanceof Error ? e.message : e)) }
    reload()
  }

  const add = () => run(async () => {
    const dir = await window.nexus.pickDirectory()
    if (dir) await k.addFolder(dir)
  })

  const search = () => run(async () => {
    setPreview(null)
    setHits(query.trim() ? await k.search(query.trim(), 40) : null)
  })

  const open = (h: KnowledgeHit) => run(async () => {
    if (h.type === 'knowledge') { setPreview({ title: h.title ?? 'Knowledge', content: h.snippet }); return }
    const src = await k.readSource(h.folderId!, h.path!)
    setPreview({ title: `${h.path} · rev ${src.revision}`, content: src.content, line: h.line })
  })

  const claudeCmd = mcp?.launch
    ? `claude mcp add nexus --scope user ${Object.entries(mcp.launch.env).map(([a, b]) => `-e ${a}="${b}"`).join(' ')} -- "${mcp.launch.command}" "${mcp.launch.args.join('" "')}"`
    : ''

  return (
    <div className="flex flex-col gap-4 max-w-5xl">
      {status && (
        <div className="grid grid-cols-4 gap-3">
          <StatCard icon="▤" label="Folders" value={status.folders} hint={`workspace ${status.workspaceId}`} />
          <StatCard icon="≣" label="Indexed files" value={status.indexed} tone="ok" />
          <StatCard icon="ƒ" label="Symbols" value={status.symbols} />
          <StatCard icon="⚠" label="Skipped / errors" value={`${status.skippedSecret} / ${status.errors}`} tone={status.errors ? 'bad' : 'warn'} />
        </div>
      )}
      {error && <div className="text-[12px] text-bad bg-bad/10 border border-bad/30 rounded-lg px-3 py-2">{error}</div>}

      <Panel title={`Connected folders (${folders.length})`} actions={<Button variant="primary" onClick={() => void add()}>Add folder…</Button>}>
        {folders.length === 0 ? (
          <Empty icon="▤" title="No folders connected" hint="Add a working folder. NEXUS indexes it read-only; .env files, keys, node_modules and build output are excluded." />
        ) : (
          <ul className="flex flex-col gap-2">
            {folders.map((f) => {
              const excludes = (JSON.parse(f.excludes) as string[]).join(', ')
              return (
                <li key={f.id} className="bg-panel2 rounded-lg px-3 py-2.5 flex flex-col gap-2">
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="text-[13px] font-medium flex items-center gap-2">
                        {f.label}
                        <Badge tone={STATUS_TONE[f.status]}>{f.status === 'indexing' ? <><Spinner /> indexing</> : f.status}</Badge>
                        <Badge tone={f.sync_policy === 'local' ? 'dim' : 'accent'}>{f.sync_policy === 'local' ? 'local' : 'shared'}</Badge>
                      </div>
                      <div className="text-[11px] text-dim truncate font-mono">{f.root_path}</div>
                      <div className="text-[11px] text-dim">
                        {f.file_count} files · last indexed {f.last_indexed_at ? new Date(f.last_indexed_at).toLocaleString() : 'never'}
                        {f.last_error && <span className="text-bad"> · {f.last_error}</span>}
                      </div>
                    </div>
                    <Button onClick={() => void run(() => k.reindex(f.id))}>Reindex</Button>
                    {f.status === 'paused'
                      ? <Button onClick={() => void run(() => k.resume(f.id))}>Resume</Button>
                      : <Button onClick={() => void run(() => k.pause(f.id))}>Pause</Button>}
                    <Button variant="danger" onClick={() => { if (confirm(`Remove ${f.label} from the index? Source files are not touched.`)) void run(() => k.removeFolder(f.id)) }}>Remove</Button>
                  </div>
                  <div className="flex gap-2 items-center text-[12px]">
                    <span className="text-dim">Project</span>
                    <Select value={f.project_id ?? ''} onChange={(e) => void run(() => k.updateFolder(f.id, { projectId: e.target.value || null }))}>
                      <option value="">— none —</option>
                      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                    <span className="text-dim">Visibility</span>
                    <Select value={f.sync_policy} onChange={(e) => void run(() => k.updateFolder(f.id, { syncPolicy: e.target.value as SyncPolicy }))}>
                      {Object.entries(POLICY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </Select>
                    <Input
                      className="flex-1"
                      defaultValue={excludes}
                      placeholder="Extra exclusions: folder or file names, comma separated"
                      onBlur={(e) => {
                        const next = e.target.value.split(',').map((s) => s.trim()).filter(Boolean)
                        if (next.join(', ') !== excludes) void run(() => k.updateFolder(f.id, { excludes: next }))
                      }}
                    />
                    <Button variant="ghost" onClick={() => void k.problems(f.id).then((p) => setProblems((s) => ({ ...s, [f.id]: p })))}>Skipped/errors</Button>
                  </div>
                  {problems[f.id] && (
                    <ul className="text-[11px] font-mono text-dim max-h-32 overflow-auto">
                      {problems[f.id]!.length === 0 && <li>none</li>}
                      {problems[f.id]!.map((p) => <li key={p.rel_path}>{p.status} · {p.rel_path}{p.error ? ` · ${p.error}` : ''}</li>)}
                    </ul>
                  )}
                  {f.sync_policy !== 'local' && (
                    <div className="text-[11px] text-warn">
                      {POLICY_LABEL[f.sync_policy]}: teammates in this Hub workspace can see {f.sync_policy === 'shared-metadata' ? 'paths, sizes and revisions' : f.sync_policy === 'shared-knowledge' ? 'extracted text, symbols and knowledge entries' : 'the full content of files you select'}. Secret and excluded files are never shared.
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Search indexed knowledge">
        <form className="flex gap-2 mb-3" onSubmit={(e) => { e.preventDefault(); void search() }}>
          <Input className="flex-1" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Symbol, keyword or phrase — e.g. TutorialController" />
          <Button type="submit" variant="primary">Search</Button>
        </form>
        {hits && hits.length === 0 && <div className="text-[12px] text-dim">No matches in indexed content.</div>}
        <div className="grid grid-cols-2 gap-3">
          <ul className="flex flex-col gap-1 max-h-[420px] overflow-auto">
            {hits?.map((h, i) => (
              <li key={i}>
                <button className="w-full text-left bg-panel2 hover:bg-panel3 rounded-lg px-3 py-2" onClick={() => void open(h)}>
                  <div className="text-[12px] font-mono flex gap-2 items-center">
                    <Badge tone={h.type === 'symbol' ? 'accent' : h.type === 'knowledge' ? 'ok' : 'dim'}>{h.type}</Badge>
                    <span className="truncate">{h.type === 'knowledge' ? h.title : `${h.path}${h.line ? `:${h.line}` : ''}`}</span>
                  </div>
                  <div className="text-[11px] text-dim truncate mt-0.5">{h.snippet}</div>
                </button>
              </li>
            ))}
          </ul>
          {preview && (
            <div className="bg-panel2 rounded-lg p-3 min-w-0">
              <div className="text-[12px] font-mono mb-2 truncate">{preview.title}</div>
              <pre className="text-[11px] font-mono max-h-[380px] overflow-auto whitespace-pre">
                {preview.content.split('\n').map((l, i) => (
                  <div key={i} className={preview.line === i + 1 ? 'bg-accent/20' : undefined}><span className="text-dim/50 select-none inline-block w-10">{i + 1}</span>{l}</div>
                ))}
              </pre>
            </div>
          )}
        </div>
      </Panel>

      <Panel title="NEXUS MCP server" actions={<Button onClick={() => void k.mcpReconnect().then(setMcp)}>Test connection</Button>}>
        <div className="flex flex-col gap-2 text-[12px]">
          <div className="flex items-center gap-2">
            <Badge tone={mcp?.state === 'ready' ? 'ok' : mcp?.state === 'error' ? 'bad' : 'warn'}>{mcp?.state ?? 'unknown'}</Badge>
            <span className="text-dim">Attached automatically to every NEXUS agent run (Claude Code via --mcp-config, Codex via -c mcp_servers).</span>
          </div>
          {mcp?.error && <div className="text-bad font-mono">{mcp.error}</div>}
          {mcp && mcp.tools.length > 0 && <div className="font-mono text-dim">{mcp.tools.join(' · ')}</div>}
          {claudeCmd && (
            <div>
              <div className="text-dim mb-1">Use from an external Claude Code terminal (user scope; leaves your other MCP servers untouched):</div>
              <code className="block bg-bg2 rounded p-2 text-[11px] break-all select-all">{claudeCmd}</code>
            </div>
          )}
        </div>
      </Panel>
    </div>
  )
}
