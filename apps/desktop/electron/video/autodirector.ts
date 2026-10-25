/**
 * NEXUS/VideoDirector — fully autonomous AI video pipeline.
 *
 * The user writes a natural-language request; NEXUS does the rest:
 *   1. If no footage exists (or the request asks to film), CAPTURE gameplay
 *      directly from a live Roblox Studio playtest: start_stop_play +
 *      screen_capture frames over the requested duration.
 *   2. Assemble the frames into an mp4 with the local ffmpeg (encoder-aware).
 *   3. Detect scene cuts, then EDIT per the request: deterministic NL parser
 *      first, agent CLI second, highlight-fallback last — the user always
 *      gets a watchable cut.
 *
 * All externalities (Studio MCP, agent CLI, ffmpeg) sit behind narrow
 * interfaces so the pipeline is testable end-to-end without live services.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { validateTimeline } from '@nexus/shared'
import type { TimelineClip, VideoAsset, VideoProject } from '@nexus/shared'
import { applyNlEdit, nlEditWithAgent, extractJsonArray, type NlAgentLike } from './nl-edit.js'
import { execCapture } from '../agents/types.js'
import { detectSceneCuts, cutsToScenes, probeAsset } from './ffmpeg.js'

export interface StudioInstance {
  id: string
  name: string | null
}

/** The slice of Studio MCP the director needs (real client or test double). */
export interface AutoStudioCapture {
  listStudios(): Promise<StudioInstance[]>
  startPlay(studioId: string): Promise<void>
  stopPlay(studioId: string): Promise<void>
  captureFrame(studioId: string, captureId: string): Promise<{ mime: string; base64: string }>
}

export interface AutoDirectResult {
  ok: boolean
  changed: boolean
  /** present when new footage was filmed */
  captured?: { assetId: string; path: string; frames: number; durationSec: number }
  applied: string[]
  reason?: string
  project: VideoProject
  /** new/updated assets the caller must persist (absent when nothing filmed) */
  newAssets?: VideoAsset[]
}

const FILM_RE = /сним[а-яё]+|запиш[а-яё]+|засн[а-яё]+|заскрин[а-яё]+|в\s+игре|запис(ать|ывай)|film|record|capture/i

function mimeExt(mime: string): string {
  if (mime.includes('png')) return 'png'
  if (mime.includes('webp')) return 'webp'
  return 'jpg'
}

/** Assemble a frame directory into an mp4, encoder-aware. */
export async function assembleFrames(framesDir: string, frameExt: string, fps: number, outPath: string, ffmpegBin: string, encoder: string): Promise<void> {
  const res = await execCapture(ffmpegBin, [
    '-y', '-framerate', String(fps), '-i', join(framesDir, `frame_%04d.${frameExt}`),
    '-vf', 'scale=1280:-2,format=yuv420p',
    ...videoEncodeArgs(encoder),
    '-c:a', 'aac', '-strict', '-2',
    '-movflags', '+faststart',
    outPath,
  ], { timeoutMs: 10 * 60_000 })
  if (res.failed) throw new Error(`ffmpeg frame assembly failed: ${res.stderr.slice(-400)}`)
}

function videoEncodeArgs(encoder: string): string[] {
  if (encoder === 'libx264') return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23']
  return ['-c:v', encoder]
}

export interface AutoDirectInput {
  request: string
  project: VideoProject
  assets: Map<string, VideoAsset>
  /** null → capture unavailable, work with existing footage only */
  capture: AutoStudioCapture | null
  /** paths & binaries for the local ffmpeg stage */
  work: { framesDir: string; outDir: string; ffmpegBin: string; ffprobeBin: string; encoder: string }
  agent?: NlAgentLike
  shots?: number
  intervalMs?: number
  fps?: number
}

/**
 * Run the full pipeline. Never throws: failures come back as
 * ok:false with an actionable reason, the input project untouched.
 */
export async function autoDirectVideo(input: AutoDirectInput): Promise<AutoDirectResult> {
  const { request, project, assets, work } = input
  const applied: string[] = []
  const newAssets: VideoAsset[] = []
  let clips = project.clips

  /* ---- 1. capture footage if needed and possible ---- */
  const wantsFilm = assets.size === 0 || FILM_RE.test(request)
  if (wantsFilm && input.capture) {
    try {
      const studios = await input.capture.listStudios()
      const pick = studios.find((s) => s.name) ?? studios[0]
      if (!pick) {
        return { ok: false, changed: false, reason: 'Roblox Studio запущена, но ни один инстанс не подключен к мосту — открой место и включи MCP-сервер', applied, project }
      }
      const shots = Math.max(4, Math.min(input.shots ?? 48, 240))
      const intervalMs = Math.max(120, input.intervalMs ?? 500)
      const fps = input.fps ?? Math.round(1000 / intervalMs)

      mkdirSync(work.framesDir, { recursive: true })
      mkdirSync(work.outDir, { recursive: true })
      await input.capture.startPlay(pick.id)
      applied.push(`playtest запущен в «${pick.name ?? pick.id.slice(0, 8)}»`)

      let frameExt = 'jpg'
      let written = 0
      try {
        for (let i = 0; i < shots; i++) {
          const frame = await input.capture.captureFrame(pick.id, `ScreenCapture_nexus_${i}`)
          frameExt = mimeExt(frame.mime)
          writeFileSync(join(work.framesDir, `frame_${String(i).padStart(4, '0')}.${frameExt}`), Buffer.from(frame.base64, 'base64'))
          written++
        }
      } catch (frameErr) {
        if (written < 4) throw frameErr
        applied.push(`захвачено ${written} кадров (поток прервался: ${String(frameErr).slice(0, 80)})`)
      } finally {
        await input.capture.stopPlay(pick.id).catch(() => undefined)
      }
      if (written < 4) {
        return { ok: false, changed: false, reason: `захвачено слишком мало кадров (${written}) — проверь, что место запущено`, applied, project }
      }

      const footagePath = join(work.outDir, `footage-${randomUUID().slice(0, 8)}.mp4`)
      await assembleFrames(work.framesDir, frameExt, fps, footagePath, work.ffmpegBin, work.encoder)
      const probe = await probeAsset(footagePath)
      if (probe.durationSec <= 0.2) {
        return { ok: false, changed: false, reason: 'собранное видео пустое — проверь ffmpeg', applied, project }
      }
      const asset: VideoAsset = { id: randomUUID(), path: footagePath, durationSec: probe.durationSec, width: probe.width, height: probe.height, fps: probe.fps, hasAudio: probe.hasAudio, addedAt: new Date().toISOString() }
      assets.set(asset.id, asset)
      newAssets.push(asset)
      applied.push(`снято ${written} кадров → ролик ${probe.durationSec.toFixed(1)} сек (${probe.width}×${probe.height})`)

      // scene map for the fresh footage
      try {
        const cuts = await detectSceneCuts(footagePath, 0.25)
        project.scenes = cutsToScenes(cuts, probe.durationSec)
        applied.push(`${project.scenes.length} сцен распознано`)
      } catch {
        applied.push('детектор сцен недоступен — монтаж по всему ролику')
      }
      clips = [{ id: `shot-${asset.id.slice(0, 8)}`, assetId: asset.id, startSec: 0, endSec: probe.durationSec, kind: 'keep', zoom: 1 }]
    } catch (e) {
      return { ok: false, changed: false, reason: `съёмка не удалась: ${String(e).slice(0, 220)}`, applied, project }
    }
  } else if (wantsFilm && !input.capture) {
    return { ok: false, changed: false, reason: 'запрос требует съёмки, но Studio MCP не подключен (Integrations → Connect)', applied, project }
  }

  /* ---- 2. edit per the request: deterministic → agent → highlights fallback ---- */
  let working: VideoProject = { ...project, clips, assetIds: [...new Set([...project.assetIds, ...newAssets.map((a) => a.id)])], updatedAt: new Date().toISOString() }

  const det = applyNlEdit(working, assets, request)
  if (det.ok) {
    working = det.project
    applied.push(...det.applied)
  } else {
    if (input.agent) {
      const ai = await nlEditWithAgent({ request, project: working, assets, agent: input.agent, cwd: work.outDir, timeoutMs: 180_000 })
      if (ai.ok) {
        working = ai.project
        applied.push(...ai.applied)
      } else {
        applied.push(`AI-монтаж отклонён (${ai.reason?.slice(0, 140)}) — собраны авто-хайлайты`)
      }
    }
    if (working === project || (!det.ok && !input.agent)) {
      // last resort so the user always gets a cut: first scenes as highlights
      const scenes = working.scenes.length > 0 ? working.scenes.filter((s) => s.endSec - s.startSec > 0.8).slice(0, 8) : [{ startSec: 0, endSec: Math.min(8, newAssets[0]?.durationSec ?? 8), score: 0.5 }]
      const srcAsset = newAssets[0]?.id ?? [...assets.keys()][0]
      if (!srcAsset) {
        return { ok: false, changed: false, reason: det.reason ?? 'нет ни footage, ни распознанной инструкции', applied, project }
      }
      clips = scenes.map((s, i) => ({ id: `auto-${i}`, assetId: srcAsset, startSec: s.startSec, endSec: Math.min(s.endSec, s.startSec + 4), kind: 'highlight' as const, zoom: 1.2 }))
      applied.push(`авто-хайлайты: ${clips.length} клипов`)
      working = { ...working, clips, updatedAt: new Date().toISOString() }
    }
  }

  const timelineErrors = validateTimeline(working.clips, assets)
  if (timelineErrors.length > 0) {
    return { ok: false, changed: false, reason: `итоговый таймлайн невалиден: ${timelineErrors[0]}`, applied, project }
  }

  return {
    ok: true,
    changed: true,
    captured: newAssets[0] ? { assetId: newAssets[0].id, path: newAssets[0].path, frames: Number(applied.find((a) => a.startsWith('снято'))?.match(/(\d+)/)?.[1] ?? 0), durationSec: newAssets[0].durationSec } : undefined,
    applied,
    project: working,
    newAssets,
  }
}

/** Production capture adapter over the stdio Studio bridge. */
export function studioCaptureFromClient(client: {
  listTools(): Promise<string[]>
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>
}): AutoStudioCapture {
  const contentOf = (raw: unknown): Array<{ type: string; text?: string; data?: string; mimeType?: string }> =>
    Array.isArray(raw) ? (raw as Array<{ type: string; text?: string; data?: string; mimeType?: string }>) : []
  return {
    async listStudios() {
      const raw = await client.callTool('list_roblox_studios', {})
      const text = contentOf(raw).map((c) => c.text ?? '').join('\n')
      const parsed = JSON.parse(text || '{}') as { studios?: StudioInstance[] }
      return parsed.studios ?? []
    },
    async startPlay(studioId) {
      await client.callTool('start_stop_play', { is_start: true, studio_id: studioId })
    },
    async stopPlay(studioId) {
      await client.callTool('start_stop_play', { is_start: false, studio_id: studioId })
    },
    async captureFrame(studioId, captureId) {
      const raw = await client.callTool('screen_capture', { capture_id: captureId, studio_id: studioId })
      const img = contentOf(raw).find((c) => c.type === 'image')
      if (!img?.data) throw new Error('screen_capture вернул кадр без изображения')
      return { mime: img.mimeType ?? 'image/jpeg', base64: img.data }
    },
  }
}

export { extractJsonArray }
