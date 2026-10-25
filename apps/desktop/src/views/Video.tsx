import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Spinner, Input } from '../components/ui'
import type { VideoProject } from '@nexus/shared'

function fmt(t: number): string {
  const m = Math.floor(t / 60)
  const s = (t % 60).toFixed(1)
  return `${m}:${s.padStart(4, '0')}`
}

export function VideoView() {
  const [projects, setProjects] = useState<VideoProject[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [nlRequest, setNlRequest] = useState('')
  const [nlStatus, setNlStatus] = useState('')

  const reload = () => void window.nexus.video.listProjects().then(setProjects)
  useEffect(reload, [])

  const active = projects.find((p) => p.id === activeId) ?? null

  const create = async () => {
    if (!name.trim()) return
    const p = await window.nexus.video.createProject(name.trim())
    setName('')
    setNlRequest('')
    setNlStatus('')
    reload()
    setActiveId(p.id)
  }

  const importAsset = async () => {
    if (!activeId) return
    const path = await window.nexus.pickFile([{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'webm'] }])
    if (!path) return
    setBusy(true)
    setStatus('probing…')
    try {
      await window.nexus.video.importAsset(activeId, path)
      setStatus('imported')
      reload()
    } catch (e) {
      setStatus(`import failed: ${String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const detectScenes = async () => {
    if (!active || active.assetIds.length === 0) return
    setBusy(true)
    setStatus('scanning scenes…')
    try {
      await window.nexus.video.detectScenes(active.id, active.assetIds[0]!, 0.3)
      setStatus('scenes detected')
      reload()
    } catch (e) {
      setStatus(`scene detection failed: ${String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const makeHighlights = async () => {
    if (!active || active.scenes.length === 0) return
    setBusy(true)
    try {
      // take the loudest/busiest scenes (heuristic: first N scenes > 1s) as highlight clips
      const scenes = active.scenes.filter((s) => s.endSec - s.startSec > 1).slice(0, 6)
      for (const s of scenes) {
        await window.nexus.video.addClip(active.id, { assetId: active.assetIds[0]!, startSec: s.startSec, endSec: Math.min(s.endSec, s.startSec + 4), kind: 'highlight', zoom: 1.2 })
      }
      setStatus(`${scenes.length} highlight clips added`)
      reload()
    } finally {
      setBusy(false)
    }
  }

  const importCaptions = async () => {
    if (!activeId) return
    const path = await window.nexus.pickFile([{ name: 'Subtitles', extensions: ['srt'] }])
    if (!path) return
    await window.nexus.video.importCaptions(activeId, path)
    reload()
  }

  const exportVideo = async () => {
    if (!activeId) return
    const out = await window.nexus.pickFile([])
    if (!out) return
    setBusy(true)
    setStatus('rendering with ffmpeg…')
    try {
      const res = await window.nexus.video.export(activeId, out.endsWith('.mp4') ? out : `${out}.mp4`)
      setStatus(res.ok ? `exported: ${res.path ?? out}` : `export failed: ${res.error?.slice(-300)}`)
    } finally {
      setBusy(false)
    }
  }

  const nlEdit = async (mode: 'deterministic' | 'agent') => {
    if (!activeId || busy || !nlRequest.trim()) return
    setBusy(true)
    setNlStatus(mode === 'agent' ? 'Агент монтирует…' : 'Применяем монтаж…')
    try {
      const result = await window.nexus.video.nlEdit(activeId, nlRequest.trim(), mode)
      setNlStatus([...result.applied, result.reason].filter(Boolean).join('; ') || (result.ok ? 'Без изменений' : 'Монтаж не выполнен'))
      if (result.ok) await window.nexus.video.listProjects().then(setProjects)
    } catch (e) {
      setNlStatus(`Монтаж не выполнен: ${String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  /** Полностью автономно: сами снимаем в Studio (если нет footage), сами монтируем. */
  const autoDirect = async (useAgent: boolean) => {
    if (!activeId || busy || !nlRequest.trim()) return
    setBusy(true)
    setNlStatus(useAgent ? '🎬 Снимаем в игре и монтируем с агентом… (до пары минут)' : '🎬 Снимаем в игре и монтируем…')
    try {
      const result = await window.nexus.video.autodirect(activeId, nlRequest.trim(), useAgent)
      const parts = [...result.applied, result.captured ? `футаж ${result.captured.durationSec.toFixed(1)}с из ${result.captured.frames} кадров` : null, result.reason].filter(Boolean)
      setNlStatus(parts.join(' · ') || (result.ok ? 'Готово' : 'Не выполнено'))
      if (result.ok) await window.nexus.video.listProjects().then(setProjects)
    } catch (e) {
      setNlStatus(`Автосъёмка не выполнена: ${String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid grid-cols-[280px_1fr] gap-4 max-w-6xl">
      <div className="flex flex-col gap-4">
        <Panel title="New project">
          <div className="flex flex-col gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Week 3 highlights" />
            <Button variant="primary" onClick={() => void create()} disabled={busy || !name.trim()}>Create</Button>
          </div>
        </Panel>
        <Panel title={`Projects (${projects.length})`}>
          {projects.length === 0 ? <Empty icon="▶" title="No video projects" /> : (
            <ul className="flex flex-col gap-1">
              {projects.map((p) => (
                <li key={p.id}>
                  <button
                    disabled={busy}
                    onClick={() => { setActiveId(p.id); setStatus(''); setNlRequest(''); setNlStatus('') }}
                    className={`w-full text-left px-3 py-2 rounded-lg text-[13px] ${activeId === p.id ? 'bg-accent/15 text-accent' : 'hover:bg-panel2 text-dim'}`}
                  >
                    {p.name} <Badge>{p.clips.length} clips</Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="flex flex-col gap-4">
        {!active ? (
          <Panel><Empty icon="▶" title="Select a project" hint="Local-first editing: FFmpeg scene detection, highlight clips, captions, vertical export" /></Panel>
        ) : (
          <Panel
            title={active.name}
            actions={
              <>
                <Button onClick={() => void importAsset()} disabled={busy}>Import footage…</Button>
                <Button onClick={() => void detectScenes()} disabled={busy || active.assetIds.length === 0}>Detect scenes</Button>
                <Button onClick={() => void makeHighlights()} disabled={busy || active.scenes.length === 0}>Auto highlights</Button>
                <Button onClick={() => void importCaptions()} disabled={busy}>Captions (.srt)</Button>
                <Button variant="primary" onClick={() => void exportVideo()} disabled={busy || active.clips.length === 0}>Export</Button>
              </>
            }
          >
            {status && <div className="text-[12px] text-dim mb-3 flex items-center gap-2">{busy && <Spinner />}{status}</div>}
            <Panel title="AI-монтаж" className="mb-3">
              <div className="flex flex-col gap-2">
                <Input aria-label="Запрос AI-монтажа" value={nlRequest} onChange={(e) => setNlRequest(e.target.value)} placeholder="первые 30 секунд; вертикальный формат" disabled={busy} />
                <div className="flex gap-2 flex-wrap">
                  <Button variant="primary" onClick={() => void nlEdit('deterministic')} disabled={busy || !nlRequest.trim()}>Применить</Button>
                  <Button onClick={() => void nlEdit('agent')} disabled={busy || !nlRequest.trim()}>Спросить агента</Button>
                  <Button onClick={() => void autoDirect(false)} disabled={busy || !nlRequest.trim()} title="Сами снимаем геймплей в Roblox Studio через MCP, затем монтируем по запросу">🎬 Снять в игре и смонтировать</Button>
                  <Button onClick={() => void autoDirect(true)} disabled={busy || !nlRequest.trim()} title="Съёмка + AI-монтаж через агента (Claude/Codex)">🎬 Снять и смонтировать с AI</Button>
                </div>
                <div role="status" className="text-[12px] text-dim">{nlStatus}</div>
              </div>
            </Panel>
            {active.assetIds.length === 0 ? (
              <Empty icon="⬒" title="No footage" hint="Import an MP4/MOV file to begin" />
            ) : (
              <div className="flex flex-col gap-3">
                <div className="text-[12px] text-dim">{active.assetIds.length} asset(s) · {active.scenes.length} scenes · {active.captions.length} caption cues</div>
                {active.scenes.length > 0 && (
                  <div className="flex h-8 rounded overflow-hidden border border-edge">
                    {active.scenes.map((s, i) => (
                      <div
                        key={i}
                        title={`${fmt(s.startSec)} – ${fmt(s.endSec)}`}
                        style={{
                          width: `${((s.endSec - s.startSec) / (active.scenes[active.scenes.length - 1]!.endSec || 1)) * 100}%`,
                          background: i % 2 ? '#232a3d' : '#1b2233',
                          borderRight: '1px solid #0b0d12',
                        }}
                      />
                    ))}
                  </div>
                )}
                <div className="text-[11px] uppercase tracking-wide text-dim">Timeline ({active.clips.length} clips)</div>
                <ul className="flex flex-col gap-1.5">
                  {active.clips.map((c) => (
                    <li key={c.id} className="flex items-center gap-3 bg-panel2 rounded-lg px-3 py-1.5 text-[12px]">
                      <Badge tone={c.kind === 'highlight' ? 'warn' : 'accent'}>{c.kind}</Badge>
                      <span className="font-mono text-dim">{fmt(c.startSec)} → {fmt(c.endSec)}</span>
                      {c.zoom > 1 && <Badge>zoom {c.zoom}×</Badge>}
                      <div className="flex-1" />
                      <Button variant="ghost" disabled={busy} onClick={async () => {
                        await window.nexus.video.updateProject(active.id, { clips: active.clips.filter((x) => x.id !== c.id) })
                        reload()
                      }}>✕</Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Panel>
        )}
      </div>
    </div>
  )
}
