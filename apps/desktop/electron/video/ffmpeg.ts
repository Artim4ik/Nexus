/**
 * Local video pipeline: FFmpeg/FFprobe discovery, probing, scene detection,
 * loudness peaks, SRT caption parsing and timeline export.
 * Rendering is 100% local FFmpeg — no paid AI video services.
 */
import { execCapture } from '../agents/types.js'
import type { CaptionCue, VideoAsset, VideoProject } from '@nexus/shared'

let FFMPEG = process.env['NEXUS_FFMPEG'] ?? 'ffmpeg'
let FFPROBE = process.env['NEXUS_FFPROBE'] ?? 'ffprobe'
let CAN_BURN_CAPTIONS = true // refined during resolveVideoBinaries
let FFMPEG_ENCODER = 'libx264' // refined during resolveVideoBinaries

/** Preferred H.264 encoders in order (software → GPU → OS media stack). */
const ENCODER_PREFERENCE = ['libx264', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf']

async function detectEncoder(candidate: string): Promise<string> {
  const encoders = await execCapture(candidate, ['-encoders', '-hide_banner'], { timeoutMs: 15_000 })
  if (encoders.failed) return 'libx264'
  const list = encoders.stdout
  for (const name of ENCODER_PREFERENCE) {
    if (new RegExp('[\\s]' + name + '[\\s]+').test(list)) return name
  }
  const any264 = /\b(h264_[a-z0-9]+)\s/.exec(list)
  return any264?.[1] ?? 'libx264'
}

/**
 * Resolve usable ffmpeg/ffprobe binaries. Machines often carry several builds
 * (e.g. a very old PATH shim next to a modern app-bundled one); we prefer the
 * first ffmpeg that supports the filters NEXUS needs (testsrc2, subtitles,
 * concat). ffprobe only needs JSON format metadata.
 */
export async function resolveVideoBinaries(extraFfmpegPaths: string[] = []): Promise<void> {
  const { existsSync } = await import('node:fs')
  const candidates = [
    ...(process.env['NEXUS_FFMPEG'] ? [process.env['NEXUS_FFMPEG']] : []),
    'ffmpeg',
    ...extraFfmpegPaths,
  ]
  // Prefer a build that can generate synthetic sources (testsrc2 OR testsrc —
  // some static builds ship testsrc only), concat timelines, and burn
  // subtitles. Highest score wins; ties keep the earlier (env/PATH) candidate.
  interface Scored {
    candidate: string
    score: number
    subs: boolean
  }
  const scored: Scored[] = []
  for (const candidate of candidates) {
    if (candidate !== 'ffmpeg' && !existsSync(candidate)) continue
    const filters = await execCapture(candidate, ['-filters', '-hide_banner'], { timeoutMs: 15_000 })
    if (filters.failed) continue
    const has = (f: string): boolean => new RegExp('[\\s]' + f + '[\\s]+').test(filters.stdout)
    const src = has('testsrc2')
    const subs = has('subtitles')
    let score = 0
    if (src) score += 2
    if (has('concat')) score += 2
    if (subs) score += 1
    if (score >= 4) scored.push({ candidate, score, subs })
  }
  const best = scored[0]
  if (best) {
    FFMPEG = best.candidate
    CAN_BURN_CAPTIONS = best.subs
    FFMPEG_ENCODER = await detectEncoder(best.candidate)
  }
  // ffprobe: env override, else PATH (metadata-only needs are modest)
  if (process.env['NEXUS_FFPROBE']) FFPROBE = process.env['NEXUS_FFPROBE']
}

export function videoBinaryInfo(): { ffmpeg: string; ffprobe: string; canBurnCaptions: boolean; encoder: string } {
  return { ffmpeg: FFMPEG, ffprobe: FFPROBE, canBurnCaptions: CAN_BURN_CAPTIONS, encoder: FFMPEG_ENCODER }
}

/** H.264 encode args appropriate for the detected encoder. */
function videoEncodeArgs(encoder: string): string[] {
  if (encoder === 'libx264') return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20']
  return ['-c:v', encoder] // hardware/MF encoders use their own defaults
}

export async function ffmpegAvailable(): Promise<boolean> {
  const res = await execCapture(FFMPEG, ['-version'], { timeoutMs: 10_000 })
  return !res.failed
}

export interface ProbeResult {
  durationSec: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
}

export async function probeAsset(path: string): Promise<ProbeResult> {
  const res = await execCapture(
    FFPROBE,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', path],
    { timeoutMs: 60_000 },
  )
  if (res.failed) throw new Error(`ffprobe failed: ${res.stderr.slice(0, 300)}`)
  const info = JSON.parse(res.stdout) as {
    format?: { duration?: string }
    streams?: Array<{ codec_type?: string; width?: number; height?: number; avg_frame_rate?: string }>
  }
  const video = info.streams?.find((s) => s.codec_type === 'video')
  const audio = info.streams?.find((s) => s.codec_type === 'audio')
  const [num, den] = (video?.avg_frame_rate ?? '30/1').split('/').map(Number)
  const fps = den ? num! / den : 30
  return {
    durationSec: Number(info.format?.duration ?? 0),
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    hasAudio: audio !== undefined,
  }
}

export interface SceneCut {
  timeSec: number
  score: number
}

/** Scene-change cut points via ffmpeg's scene filter. */
export async function detectSceneCuts(path: string, threshold = 0.3): Promise<SceneCut[]> {
  const res = await execCapture(
    FFMPEG,
    ['-i', path, '-filter:v', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-'],
    { timeoutMs: 300_000 },
  )
  // showinfo lines appear on stderr: "... pts_time:1.000 ... scene_score:0.68"
  const cuts: SceneCut[] = []
  const lines = (res.stderr + res.stdout).split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const timeMatch = /pts_time:([\d.]+)/.exec(line)
    const scoreMatch = /scene_score:([\d.]+)/.exec(line)
    if (timeMatch) {
      cuts.push({ timeSec: Number(timeMatch[1]), score: scoreMatch ? Number(scoreMatch[1]) : 0 })
    }
  }
  return cuts.sort((a, b) => a.timeSec - b.timeSec)
}

/** Convert cut points to scene ranges covering the whole duration. */
export function cutsToScenes(cuts: SceneCut[], durationSec: number): Array<{ startSec: number; endSec: number; score: number }> {
  const bounds = [0, ...cuts.map((c) => c.timeSec), durationSec]
  const scenes: Array<{ startSec: number; endSec: number; score: number }> = []
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i]!
    const end = bounds[i + 1]!
    if (end - start < 0.05) continue
    scenes.push({ startSec: start, endSec: end, score: i < cuts.length ? (cuts[i]?.score ?? 0) : 0 })
  }
  return scenes
}

/**
 * Audio loudness peaks (RMS) via astats windows. Returns timestamps of
 * windows whose RMS is at least `boostDb` above the median — a cheap,
 * deterministic "action peak" heuristic.
 */
export async function detectLoudnessPeaks(
  path: string,
  windowSec = 0.5,
  boostDb = 6,
): Promise<number[]> {
  const res = await execCapture(
    FFMPEG,
    [
      '-i', path,
      '-af', `astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,
      '-f', 'null', '-',
    ],
    { timeoutMs: 300_000 },
  )
  const text = res.stdout + res.stderr
  const samples: Array<{ t: number; rms: number }> = []
  let currentT: number | null = null
  for (const line of text.split('\n')) {
    const tMatch = /pts_time:([\d.]+)/.exec(line)
    if (tMatch) currentT = Number(tMatch[1])
    const rmsMatch = /lavfi\.astats\.Overall\.RMS_level=(-?[\d.]+|-inf)/.exec(line)
    if (rmsMatch && currentT !== null) {
      const rms = rmsMatch[1] === '-inf' ? -100 : Number(rmsMatch[1])
      samples.push({ t: currentT, rms })
    }
  }
  if (samples.length === 0) return []
  const sorted = samples.map((s) => s.rms).sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)] ?? -40
  return samples.filter((s) => s.rms >= median + boostDb).map((s) => s.t)
}

/* ---------------- captions ---------------- */

export function parseSrt(srt: string): CaptionCue[] {
  const cues: CaptionCue[] = []
  const toSec = (stamp: string): number => {
    const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(stamp)
    if (!m) return 0
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000
  }
  const blocks = srt.replace(/\r/g, '').split(/\n\n+/)
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '')
    const timeLine = lines.find((l) => l.includes('-->'))
    if (!timeLine) continue
    const [from, to] = timeLine.split('-->')
    const text = lines.slice(lines.indexOf(timeLine) + 1).join('\n').trim()
    if (!text) continue
    cues.push({
      id: crypto.randomUUID(),
      startSec: toSec(from ?? ''),
      endSec: toSec(to ?? ''),
      text,
      style: 'karaoke',
    })
  }
  return cues
}

export function cuesToSrt(cues: CaptionCue[]): string {
  const fmt = (t: number): string => {
    const h = String(Math.floor(t / 3600)).padStart(2, '0')
    const m = String(Math.floor((t % 3600) / 60)).padStart(2, '0')
    const s = String(Math.floor(t % 60)).padStart(2, '0')
    const ms = String(Math.round((t % 1) * 1000)).padStart(3, '0')
    return `${h}:${m}:${s},${ms}`
  }
  return cues
    .map((c, i) => `${i + 1}\n${fmt(c.startSec)} --> ${fmt(c.endSec)}\n${c.text}\n`)
    .join('\n')
}

/* ---------------- export ---------------- */

export const FORMAT_TARGETS = {
  tiktok: { w: 1080, h: 1920 },
  shorts: { w: 1080, h: 1920 },
  reels: { w: 1080, h: 1920 },
  landscape: { w: 1920, h: 1080 },
} as const

/**
 * Build the ffmpeg args for a timeline export. Pure function (unit-testable):
 * clips are trimmed per-input, scaled/cropped to the target format, optional
 * zoom punch-ins and speed ramps applied, then concatenated and captioned via
 * generated ASS/SRT with speech-ducked BGM music.
 */
export function buildExportArgs(input: {
  project: VideoProject
  assets: Map<string, VideoAsset>
  srtPath?: string
  captionsPath?: string
  musicPath?: string
  outPath: string
  /** false → skip burning even if an srt is given (capability fallback) */
  burnCaptions?: boolean
  /** H.264 encoder detected for this machine's ffmpeg build */
  videoEncoder?: string
}): string[] {
  const { project, assets, outPath } = input
  const rawSubs = input.captionsPath ?? input.srtPath
  const subsPath = input.burnCaptions === false ? undefined : rawSubs
  const target = FORMAT_TARGETS[project.exportFormat] ?? FORMAT_TARGETS.tiktok!
  const clips = project.clips.filter((c) => c.kind !== 'cut')
  if (clips.length === 0) throw new Error('timeline has no keep/highlight clips')

  const args: string[] = ['-y']
  const filters: string[] = []
  let inputIndex = 0

  for (const clip of clips) {
    const asset = assets.get(clip.assetId)
    if (!asset) throw new Error(`clip ${clip.id}: asset missing`)
    args.push('-ss', clip.startSec.toFixed(3), '-t', (clip.endSec - clip.startSec).toFixed(3), '-i', asset.path)
    const v = `${inputIndex}:v`
    const a = `${inputIndex}:a`
    const zoom = clip.zoom > 1.01 ? clip.zoom : 1
    const speed = clip.speed && clip.speed > 0.2 ? clip.speed : 1

    let vFilters = `scale=${target.w}:${target.h}:force_original_aspect_ratio=increase,`
    if (zoom > 1) {
      vFilters += `scale=iw*${zoom.toFixed(3)}:ih*${zoom.toFixed(3)},crop=${target.w}:${target.h},`
    } else {
      vFilters += `crop=${target.w}:${target.h},`
    }
    if (Math.abs(speed - 1) > 0.05) {
      vFilters += `setpts=${(1 / speed).toFixed(3)}*PTS,`
    }
    vFilters += `setsar=1,fps=30,format=yuv420p[v${inputIndex}]`
    filters.push(`[${v}]${vFilters}`)

    // Audio stream for this clip
    let aFilters = 'aresample=48000,aformat=sample_fmts=fltp'
    if (Math.abs(speed - 1) > 0.05) {
      aFilters += `,atempo=${speed.toFixed(3)}`
    }
    filters.push(`[${a}]${aFilters}[a${inputIndex}]`)
    inputIndex++
  }

  const vParts = clips.map((_, i) => `[v${i}]`).join('')
  const aParts = clips.map((_, i) => `[a${i}]`).join('')
  if (clips.length > 1) {
    filters.push(`${vParts}concat=n=${clips.length}:v=1:a=0[vcat]`)
    filters.push(`${aParts}concat=n=${clips.length}:v=0:a=1[acat]`)
  } else {
    // older ffmpeg builds reject concat with n=1 ("out of range [2 - …]"); one clip needs no concat
    filters.push('[v0]null[vcat]', '[a0]anull[acat]')
  }

  let finalVideo = '[vcat]'
  if (subsPath) {
    const escaped = subsPath.replaceAll('\\', '/').replaceAll(':', '\\:').replaceAll("'", "\\'")
    if (subsPath.endsWith('.ass')) {
      filters.push(`[vcat]ass='${escaped}'[vsub]`)
    } else {
      const style = 'FontSize=18,PrimaryColour=&H00FFFFFF,OutlineColour=&H90000000,BorderStyle=1,Outline=2,MarginV=60'
      filters.push(`[vcat]subtitles='${escaped}':force_style='${style}'[vsub]`)
    }
    finalVideo = '[vsub]'
  }

  let finalAudio = '[acat]'
  const musicPath = input.musicPath ?? project.music?.path
  if (musicPath && !musicPath.startsWith('builtin:')) {
    args.push('-i', musicPath)
    const mIdx = inputIndex
    const vol = project.music?.volume ?? 0.6
    if (project.music?.ducking && project.captions.length > 0) {
      const ducked = (vol * 0.25).toFixed(2)
      const normal = vol.toFixed(2)
      const cond = project.captions.map((c) => `between(t,${c.startSec.toFixed(2)},${c.endSec.toFixed(2)})`).join('+')
      filters.push(`[${mIdx}:a]volume='if(${cond},${ducked},${normal})':eval=frame[mduck]`)
      filters.push(`[acat][mduck]amix=inputs=2:duration=first:dropout_transition=2[afinal]`)
    } else {
      filters.push(`[${mIdx}:a]volume=${vol.toFixed(2)}[mvol]`)
      filters.push(`[acat][mvol]amix=inputs=2:duration=first[afinal]`)
    }
    finalAudio = '[afinal]'
  }

  args.push(
    '-filter_complex', filters.join(';'),
    '-map', finalVideo, '-map', finalAudio,
    ...videoEncodeArgs(input.videoEncoder ?? 'libx264'),
    // `-strict -2`: aac is flagged experimental on old builds; no-op elsewhere
    '-c:a', 'aac', '-b:a', '128k', '-strict', '-2',
    '-movflags', '+faststart',
    outPath,
  )
  return args
}

export async function exportTimeline(input: {
  project: VideoProject
  assets: Map<string, VideoAsset>
  captionsSrtPath?: string
  captionsPath?: string
  musicPath?: string
  outPath: string
}): Promise<{
  ok: boolean
  error?: string
  durationMs: number
  captionsBurned: boolean
  srtSidecarPath?: string
  assSidecarPath?: string
}> {
  const captionsFile = input.captionsPath ?? input.captionsSrtPath
  const run = (burnCaptions: boolean) =>
    execCapture(
      FFMPEG,
      buildExportArgs({ ...input, captionsPath: captionsFile, burnCaptions, videoEncoder: FFMPEG_ENCODER }),
      { timeoutMs: 30 * 60_000 },
    )
  const start = Date.now()
  let burn = CAN_BURN_CAPTIONS
  let res = await run(burn)
  // Some builds list the subtitles filter but lack options like force_style
  // (or libass entirely): fall back to a caption-less export + sidecar.
  if (res.failed && burn && captionsFile) {
    burn = false
    res = await run(burn)
  }
  let srtSidecarPath: string | undefined
  let assSidecarPath: string | undefined
  if (!burn && captionsFile) {
    try {
      const { copyFileSync } = await import('node:fs')
      const ext = captionsFile.endsWith('.ass') ? '.ass' : '.srt'
      const sidecar = input.outPath.replace(/\.mp4$/i, '') + ext
      copyFileSync(captionsFile, sidecar)
      if (ext === '.ass') assSidecarPath = sidecar
      else srtSidecarPath = sidecar
    } catch { /* sidecar is best-effort */ }
  }
  return {
    ok: !res.failed,
    error: res.failed ? res.stderr.slice(-1500) : undefined,
    durationMs: Date.now() - start,
    captionsBurned: burn,
    srtSidecarPath,
    assSidecarPath,
  }
}

/** Optional local transcription via faster-whisper (python bridge). */
export async function transcribeStatus(): Promise<{ available: boolean; engine: string | null }> {
  const res = await execCapture('python', ['-c', 'import faster_whisper; print(faster_whisper.__version__)'], { timeoutMs: 20_000 })
  if (!res.failed && res.stdout.trim()) {
    return { available: true, engine: `faster-whisper ${res.stdout.trim()}` }
  }
  return { available: false, engine: null }
}
