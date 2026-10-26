/**
 * Natural-language video editing bridge.
 *
 * Two paths, both ending in a VALIDATED timeline (never partial application):
 *  1. Deterministic intent parser (no AI): a fixed set of high-confidence
 *     commands in Russian and English applied to a VideoProject.
 *  2. Agent path: the request + current timeline are sent to a local
 *     headless agent CLI; the agent must return a strict JSON array of
 *     clips, which is zod-validated, asset-checked and timeline-checked.
 */
import { z } from 'zod'
import { validateTimeline } from '@nexus/shared'
import type { TimelineClip, VideoAsset, VideoProject } from '@nexus/shared'
import { applyTemplate, recordRevision, revertRevision, type ViralTemplateType } from './templates.js'

export interface NlEditResult {
  ok: boolean
  /** true when the request changed the project */
  changed: boolean
  /** human-readable refusal reason when ok === false */
  reason?: string
  /** human-readable descriptions of what was applied */
  applied: string[]
  project: VideoProject
}

/** Minimal agent surface (satisfied by AgentRegistry handles and ScriptAdapter). */
export interface NlAgentLike {
  run(
    taskId: string,
    spec: { prompt: string; cwd: string; images?: string[]; timeoutMs?: number; extraArgs?: string[]; sandbox?: 'read-only' | 'workspace-write' },
    onEvent: (ev: { type: string; resultText?: string; text?: string }) => void,
  ): Promise<{ taskId: string; cancel(): Promise<void> }>
}

/* ------------------------------------------------------------------ */
/* deterministic parser                                                */
/* ------------------------------------------------------------------ */

const ZOOM_DEFAULT = 1.4

/** Keep only the first `seconds` of the timeline (clips run back-to-back). */
function trimTimelineStart(clips: TimelineClip[], seconds: number): { clips: TimelineClip[]; note: string } | null {
  let acc = 0
  const out: TimelineClip[] = []
  for (const c of clips) {
    const dur = c.endSec - c.startSec
    if (acc + dur <= seconds + 1e-6) {
      out.push(c)
      acc += dur
      continue
    }
    const keep = Math.max(seconds - acc, 0.05)
    if (keep > 0.05) out.push({ ...c, endSec: c.startSec + keep })
    acc += dur
    break
  }
  if (out.length === 0) return null
  return { clips: out, note: `таймлайн обрезан до первых ${seconds} сек` }
}

/** Drop the clip(s) overlapping scene N (1-based) — or clip N when scenes are absent. */
function removeScene(project: VideoProject, sceneNumber: number): { clips: TimelineClip[]; note: string } | null {
  const active = project.clips.filter((c) => c.kind !== 'cut')
  if (sceneNumber < 1) return null
  if (project.scenes.length > 0) {
    const scene = project.scenes[sceneNumber - 1]
    if (!scene) return null
    const tol = 0.05
    const kept = active.filter(
      (c) => c.endSec <= scene.startSec + tol || c.startSec >= scene.endSec - tol,
    )
    if (kept.length === active.length) return null
    return { clips: kept, note: `удалена сцена ${sceneNumber} (${scene.startSec.toFixed(1)}–${scene.endSec.toFixed(1)} сек)` }
  }
  // no scene map: treat the request as "remove clip N" of the active timeline
  if (sceneNumber > active.length) return null
  const kept = active.filter((_, i) => i !== sceneNumber - 1)
  return { clips: kept, note: `удалён клип ${sceneNumber}` }
}

interface Intent {
  re: RegExp
  apply(project: VideoProject, arg?: number): { patch?: Partial<VideoProject>; clips?: TimelineClip[]; note: string } | null
}

const INTENTS: Intent[] = [
  {
    // «первые 30 секунд», «обрежь до 30 сек», «keep the first 30 seconds», «first 30s»
    re: /(?:первые\s+(\d+(?:[.,]\d+)?)\s*(?:сек|секунд[а-яё]*|с)|обреж[а-яё]*\s+до\s+(\d+(?:[.,]\d+)?)\s*(?:сек|секунд[а-яё]*|с)|first\s+(\d+(?:[.,]\d+)?)\s*(?:seconds?|s)\b|keep\s+the\s+first\s+(\d+(?:[.,]\d+)?)\s*(?:seconds?|s)\b|trim\s+to\s+(\d+(?:[.,]\d+)?)\s*(?:seconds?|s)\b)/i,
    apply(project, arg) {
      const seconds = arg ?? 0
      if (seconds <= 0) return null
      const active = project.clips.filter((c) => c.kind !== 'cut')
      const res = trimTimelineStart(active, seconds)
      return res ? { clips: res.clips, note: res.note } : null
    },
  },
  {
    // «убери сцену 2», «удали сцену №2», «delete scene 2», «remove the 2nd scene»
    re: /(?:убер[а-яё]+|удал[а-яё]+)\s+сцену\s*№?\s*(\d+)|(?:delete|remove|drop)\s+(?:the\s+)?(\d+)(?:st|nd|rd|th)?\s+scene|(?:delete|remove|drop)\s+(?:the\s+)?scene\s*№?\s*(\d+)/i,
    apply(project, arg) {
      const n = arg ?? 0
      if (n <= 0) return null
      const res = removeScene(project, n)
      return res ? { clips: res.clips, note: res.note } : null
    },
  },
  {
    // «зум на последнем клипе», «zoom (in) on the last clip»
    re: /зум[а-яё]*(?:\s+на)?\s+последн[а-яё]+\s+клип[а-яё]*|zoom(?:\s+in)?\s+on\s+the\s+last\s+clip/i,
    apply(project) {
      const active = project.clips.filter((c) => c.kind !== 'cut')
      const last = active[active.length - 1]
      if (!last) return null
      const clips = active.map((c, i) => (i === active.length - 1 ? { ...c, zoom: ZOOM_DEFAULT } : c))
      return { clips, note: `зум ×${ZOOM_DEFAULT} на последнем клипе (${last.id.slice(0, 6)}…)` }
    },
  },
  {
    // «вертикальный формат», «сделай 9:16», «vertical format», «make it 9:16»
    re: /вертикальн[а-яё]*\s*(?:формат|видео|формат)?|9\s*[:x×]\s*16|vertical\s*(?:format|video)?|make\s+it\s+(?:vertical|9\s*[:x×]\s*16)/i,
    apply() {
      return { patch: { exportFormat: 'tiktok' as const }, note: 'формат: вертикальный 1080×1920' }
    },
  },
  {
    // «быстрее», «ускорь», «make it faster», «faster», «speed up»
    re: /(?:сделай\s+)?быстр[ее|ей]+|ускор[а-яё]+|faster|make\s+it\s+faster|speed\s+up/i,
    apply(project, arg) {
      const active = project.clips.filter((c) => c.kind !== 'cut')
      if (active.length === 0) return null
      const factor = arg && arg > 1 ? arg : 1.35
      const clips = active.map((c) => ({
        ...c,
        speed: Math.min(4, Math.round(((c.speed || 1) * factor) * 100) / 100),
      }))
      return { clips, note: `темп ускорен в ×${factor.toFixed(2)} (скорость клипов увеличена)` }
    },
  },
  {
    // «медленнее», «замедли», «slow-mo», «slower», «make it slower»
    re: /(?:сделай\s+)?медленн[ее|ей]+|замедл[а-яё]+|slow[- ]?mo|slower|make\s+it\s+slower/i,
    apply(project, arg) {
      const active = project.clips.filter((c) => c.kind !== 'cut')
      if (active.length === 0) return null
      const factor = arg && arg < 1 && arg > 0 ? arg : 0.65
      const clips = active.map((c) => ({
        ...c,
        speed: Math.max(0.25, Math.round(((c.speed || 1) * factor) * 100) / 100),
      }))
      return { clips, note: `замедлен темп в ×${factor.toFixed(2)} (slow-mo)` }
    },
  },
  {
    // «кроссфейд», «переходы», «xfade», «transitions»
    re: /кроссфейд[а-яё]*|переход[а-яё]*|xfade|transitions?/i,
    apply(project) {
      const active = project.clips.filter((c) => c.kind !== 'cut')
      if (active.length === 0) return null
      const clips = active.map((c, i) => (i < active.length - 1 ? { ...c, transition: { type: 'xfade' as const, durationSec: 0.5 } } : c))
      return { clips, note: 'добавлены плавные переходы crossfade (0.5с) между клипами' }
    },
  },
]

/** Extract the (first) numeric argument for an intent from the matched text. */
function intentArg(match: RegExpExecArray): number | undefined {
  for (const g of match.slice(1)) {
    if (g !== undefined) return Number(g.replace(',', '.'))
  }
  return undefined
}

/**
 * Apply deterministic NL commands to a project. Returns ok:false when
 * nothing recognizable was requested or validation failed — the input
 * project is returned untouched in both cases.
 */
export function applyNlEdit(
  project: VideoProject,
  assets: Map<string, VideoAsset>,
  request: string,
): NlEditResult {
  const text = request.toLowerCase()
  let clips: TimelineClip[] | undefined
  let exportFormat: VideoProject['exportFormat'] | undefined
  const applied: string[] = []

  // Check for undo/revert
  if (/отмен[иа-яё]|откат[а-яё]*|undo|revert/i.test(text)) {
    const latestRev = project.revisions?.[0]
    if (latestRev) {
      const reverted = revertRevision(project, latestRev.id)
      return {
        ok: true,
        changed: true,
        applied: [`Откат к предыдущей версии «${latestRev.label}»`],
        project: reverted,
      }
    }
  }

  // Check for viral templates
  if ((/тикток|tiktok/i.test(text) && /шаблон|template|хук|hook|сделай|make/i.test(text)) && assets.size > 0) {
    const res = applyTemplate(project, assets, 'tiktok_hook')
    return {
      ok: true,
      changed: true,
      applied: [res.note],
      project: res.project,
    }
  }

  if ((/трейлер|trailer/i.test(text) && /шаблон|template|сделай|make|30/i.test(text)) && assets.size > 0) {
    const res = applyTemplate(project, assets, 'trailer_30s')
    return {
      ok: true,
      changed: true,
      applied: [res.note],
      project: res.project,
    }
  }

  if ((/мем|meme/i.test(text)) && assets.size > 0) {
    const res = applyTemplate(project, assets, 'meme_edit')
    return {
      ok: true,
      changed: true,
      applied: [res.note],
      project: res.project,
    }
  }

  for (const intent of INTENTS) {
    const re = new RegExp(intent.re.source, 'i')
    const m = re.exec(text)
    if (!m) continue
    const result = intent.apply(project, intentArg(m))
    if (!result) continue
    if (result.clips) clips = result.clips
    if (result.patch?.exportFormat) exportFormat = result.patch.exportFormat
    applied.push(result.note)
  }

  if (applied.length === 0) {
    return { ok: false, changed: false, reason: 'не распознал инструкцию — попробуй: «первые 30 секунд», «убери сцену 2», «зум на последнем клипе», «вертикальный формат», «быстрее», «медленнее», «шаблон тикток», «трейлер 30 сек»', applied, project }
  }

  const nextClips = clips ?? project.clips
  const errors = validateTimeline(nextClips, assets)
  if (errors.length > 0) {
    return { ok: false, changed: false, reason: `результат не прошёл валидацию таймлайна: ${errors[0]}`, applied, project }
  }

  const projectWithRev = recordRevision(project, request)

  return {
    ok: true,
    changed: true,
    applied,
    project: {
      ...projectWithRev,
      clips: nextClips,
      exportFormat: exportFormat ?? project.exportFormat,
      updatedAt: new Date().toISOString(),
    },
  }
}

/* ------------------------------------------------------------------ */
/* agent path                                                          */
/* ------------------------------------------------------------------ */

const AgentClip = z.object({
  id: z.string().optional(),
  assetId: z.string().min(1),
  startSec: z.number().nonnegative(),
  endSec: z.number().positive(),
  kind: z.enum(['keep', 'cut', 'highlight']).default('keep'),
  zoom: z.number().min(1).max(3).default(1),
  label: z.string().optional(),
})
const AgentClips = z.array(AgentClip).min(1).max(200)

/**
 * Agents wrap clip arrays in many dialects: bare arrays, {"clips": [...]},
 * {"timeline": [...]}, markdown fences, trailing commas, prose around all of
 * it. Normalize to a strict clip array or refuse — never half-apply.
 */
export function extractAgentClips(text: string): unknown[] | null {
  const candidates: string[] = []
  const direct = extractJsonArray(text)
  if (direct) candidates.push(direct)
  // object wrapper: first balanced object, then read clips/timeline/clipList
  const objStart = text.indexOf('{')
  if (objStart !== -1) {
    let depth = 0
    let inStr = false
    let esc = false
    for (let i = objStart; i < text.length; i++) {
      const ch = text[i]!
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === '"') inStr = !inStr
      if (inStr) continue
      if (ch === '{') depth++
      if (ch === '}') {
        depth--
        if (depth === 0) {
          candidates.push(text.slice(objStart, i + 1))
          break
        }
      }
    }
  }
  for (const cand of candidates) {
    try {
      let parsed: unknown = JSON.parse(cand)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>
        parsed = obj['clips'] ?? obj['timeline'] ?? obj['clipList'] ?? obj['result']
      }
      if (Array.isArray(parsed) && parsed.length > 0) return parsed
    } catch {
      // trailing commas are the most common agent slip — try once more
      try {
        const fixed = cand.replace(/,\s*([\]}])/g, '$1')
        let parsed: unknown = JSON.parse(fixed)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>
          parsed = obj['clips'] ?? obj['timeline'] ?? obj['clipList'] ?? obj['result']
        }
        if (Array.isArray(parsed) && parsed.length > 0) return parsed
      } catch { /* next candidate */ }
    }
  }
  return null
}

/** Extract the first balanced top-level JSON array from free text. */
export function extractJsonArray(text: string): string | null {
  const start = text.indexOf('[')
  if (start === -1) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === '"') inString = !inString
    if (inString) continue
    if (ch === '[') depth++
    if (ch === ']') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

function summarizeProject(project: VideoProject, assets: Map<string, VideoAsset>): string {
  const assetLines = [...assets.values()]
    .map((a) => `- assetId=${a.id} path=${JSON.stringify(a.path)} duration=${a.durationSec.toFixed(2)}s`)
    .join('\n')
  const clipLines = project.clips
    .filter((c) => c.kind !== 'cut')
    .map((c) => `- { assetId: ${JSON.stringify(c.assetId)}, startSec: ${c.startSec.toFixed(2)}, endSec: ${c.endSec.toFixed(2)}, kind: ${JSON.stringify(c.kind)}, zoom: ${c.zoom} }`)
    .join('\n')
  return [
    `Timeline clips (in order):`,
    clipLines || '(empty)',
    `Available assets:`,
    assetLines,
    `Export format: ${project.exportFormat}`,
  ].join('\n')
}

const AGENT_SYSTEM = [
  'You are NEXUS/VideoEditor. You translate a natural-language editing request into a new timeline.',
  'Respond with ONLY a JSON array of clips (no markdown, no commentary). Each element:',
  '{ "assetId": string (must be one of the available assets), "startSec": number, "endSec": number, "kind": "keep"|"cut"|"highlight", "zoom": number 1..3 }',
  'Rules: keep clips ordered and non-overlapping per asset; endSec > startSec; endSec within asset duration;',
  'omitted parts of the timeline mean deletion. Never invent assetIds.',
].join('\n')

export async function nlEditWithAgent(input: {
  request: string
  project: VideoProject
  assets: Map<string, VideoAsset>
  agent: NlAgentLike
  cwd: string
  timeoutMs?: number
}): Promise<NlEditResult> {
  const { request, project, assets, agent, cwd } = input
  const timeoutMs = input.timeoutMs ?? 120_000
  const taskId = `nl-video-${Date.now()}`

  const prompt = [AGENT_SYSTEM, '', '--- CURRENT STATE ---', summarizeProject(project, assets), '', '--- REQUEST ---', request].join('\n')

  let resultText: string | undefined
  let failure: string | undefined
  const handle = await agent.run(taskId, { prompt, cwd, timeoutMs, extraArgs: [], sandbox: 'read-only' }, (ev) => {
    if (ev.type === 'finished') {
      // agents/adapters may emit several finished events (own + synthetic) —
      // a result-bearing one must never be overwritten by an empty one
      if (ev.resultText) resultText = ev.resultText
      else if (resultText === undefined) failure = 'агент завершился без результата'
    }
    if (ev.type === 'error' && !resultText && ev.text) failure = ev.text
  })

  const deadline = Date.now() + timeoutMs
  while (resultText === undefined && failure === undefined) {
    if (Date.now() > deadline) {
      await handle.cancel().catch(() => undefined)
      return { ok: false, changed: false, reason: `агент не уложился в ${Math.round(timeoutMs / 1000)} сек — правка не применена`, applied: [], project }
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  await handle.cancel().catch(() => undefined)

  if (resultText === undefined) {
    return { ok: false, changed: false, reason: `агент не вернул таймлайн: ${failure ?? 'нет данных'}`, applied: [], project }
  }

  const rawClips = extractAgentClips(resultText)
  if (!rawClips) {
    // keep a snippet of the raw answer — refusals must carry the agent's own
    // words (e.g. session limits) so the user sees WHY, not just that it failed
    const snippet = resultText.trim().slice(0, 160)
    return { ok: false, changed: false, reason: `в ответе агента нет распознаваемого JSON с клипами — правка не применена (ответ агента: "${snippet}")`, applied: [], project }
  }

  const check = AgentClips.safeParse(rawClips)
  if (!check.success) {
    return { ok: false, changed: false, reason: `JSON агента не соответствует схеме: ${check.error.issues[0]?.message ?? 'unknown'} — правка не применена`, applied: [], project }
  }
  const parsed = check.data

  for (const clip of parsed) {
    const asset = assets.get(clip.assetId)
    if (!asset) {
      return { ok: false, changed: false, reason: `агент ссылается на неизвестный assetId ${clip.assetId} — правка не применена`, applied: [], project }
    }
  }

  const clips: TimelineClip[] = parsed.map((c, i) => ({
    id: c.id ?? `nl-${taskId}-${i}`,
    assetId: c.assetId,
    startSec: c.startSec,
    endSec: c.endSec,
    kind: c.kind,
    zoom: c.zoom,
    label: c.label,
  }))

  const errors = validateTimeline(clips, assets)
  if (errors.length > 0) {
    return { ok: false, changed: false, reason: `таймлайн агента невалиден: ${errors[0]} — правка не применена`, applied: [], project }
  }

  // The agent contract carries clips only; a format intent in the same request
  // («вертикальный», "9:16") is applied by the deterministic rules instead of being dropped.
  const format = INTENTS
    .map((intent) => {
      const m = new RegExp(intent.re.source, 'i').exec(request.toLowerCase())
      return m ? intent.apply(project, intentArg(m)) : null
    })
    .find((r) => r?.patch?.exportFormat)

  return {
    ok: true,
    changed: true,
    applied: [`AI-монтаж: ${clips.length} клип(ов) из запроса «${request.slice(0, 60)}»`, ...(format ? [format.note] : [])],
    project: { ...project, clips, exportFormat: format?.patch?.exportFormat ?? project.exportFormat, updatedAt: new Date().toISOString() },
  }
}
