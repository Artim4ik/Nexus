/**
 * Music Beat Detection, Cut Synchronization & Speech Ducking.
 *
 * Implements:
 * 1. Audio transient & RMS onset detection to calculate BPM and beat grids.
 * 2. Beat snapping: aligns clip boundaries and zoom punch-ins to musical beats.
 * 3. Speech ducking: lowers music track volume when captions/dialogue are active.
 * 4. Local catalog of royalty-free game tracks.
 */
import { execCapture } from '../agents/types.js'
import { videoBinaryInfo } from './ffmpeg.js'
import type { TimelineClip, CaptionCue, MusicTrackConfig } from '@nexus/shared'

export interface MusicTrackMetadata {
  id: string
  title: string
  bpm: number
  genre: string
  license: string
  path: string
}

/** Built-in royalty-free music presets */
export const BUILTIN_TRACKS: MusicTrackMetadata[] = [
  {
    id: 'cyber-pulse',
    title: 'Cyber Pulse (High Energy Synth)',
    bpm: 128,
    genre: 'Synthwave / Action',
    license: 'CC0 Public Domain - Safe for TikTok & YouTube monetization',
    path: 'builtin:cyber-pulse',
  },
  {
    id: 'roblox-hyper',
    title: 'Roblox Hyper Beat (Speedrun EDM)',
    bpm: 140,
    genre: 'EDM / Gaming',
    license: 'CC0 Public Domain - Safe for TikTok & YouTube monetization',
    path: 'builtin:roblox-hyper',
  },
  {
    id: 'trap-hype',
    title: 'Victory Trap (Bass Drop)',
    bpm: 130,
    genre: 'Trap / Hip-Hop',
    license: 'CC0 Public Domain - Safe for TikTok & YouTube monetization',
    path: 'builtin:trap-hype',
  },
]

export interface BeatDetectionResult {
  bpm: number
  beatTimes: number[]
}

/**
 * Detect musical beat grid and BPM from an audio or video file using FFmpeg energy transients.
 */
export async function detectBeats(audioPath: string): Promise<BeatDetectionResult> {
  const info = videoBinaryInfo()
  // Analyze audio with high-pass and RMS peak logging
  const res = await execCapture(
    info.ffmpeg,
    [
      '-i', audioPath,
      '-af', 'highpass=f=150,lowpass=f=3000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
      '-f', 'null', '-',
    ],
    { timeoutMs: 120_000 },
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

  if (samples.length < 10) {
    // Fallback default: 128 BPM grid
    return generateDefaultBeatGrid(128, 60)
  }

  // Find local maxima / energy peaks
  const peaks: number[] = []
  const windowSize = 5
  for (let i = windowSize; i < samples.length - windowSize; i++) {
    const s = samples[i]!
    if (s.rms < -24) continue // ignore silence or very quiet segments
    let isPeak = true
    for (let j = i - windowSize; j <= i + windowSize; j++) {
      if (j !== i && (samples[j]?.rms ?? -100) >= s.rms) {
        isPeak = false
        break
      }
    }
    if (isPeak) {
      peaks.push(s.t)
      i += windowSize // debounce
    }
  }

  if (peaks.length < 4) {
    return generateDefaultBeatGrid(128, samples[samples.length - 1]?.t ?? 60)
  }

  // Estimate intervals between adjacent peaks
  const intervals: number[] = []
  for (let i = 1; i < peaks.length; i++) {
    const delta = peaks[i]! - peaks[i - 1]!
    if (delta >= 0.28 && delta <= 0.8) { // 75 BPM to 215 BPM range
      intervals.push(delta)
    }
  }

  let avgInterval = 60 / 128
  if (intervals.length > 0) {
    intervals.sort((a, b) => a - b)
    avgInterval = intervals[Math.floor(intervals.length / 2)]!
  }

  const estimatedBpm = Math.round(60 / avgInterval)
  const bpm = Math.max(80, Math.min(180, estimatedBpm))

  return {
    bpm,
    beatTimes: peaks,
  }
}

function generateDefaultBeatGrid(bpm: number, durationSec: number): BeatDetectionResult {
  const beatInterval = 60 / bpm
  const beatTimes: number[] = []
  for (let t = 0; t < durationSec; t += beatInterval) {
    beatTimes.push(Number(t.toFixed(3)))
  }
  return { bpm, beatTimes }
}

/**
 * Snap timeline clip cuts to the nearest beat within a tolerance window.
 */
export function snapClipsToBeatGrid(
  clips: TimelineClip[],
  beatTimes: number[],
  toleranceSec = 0.35,
): { clips: TimelineClip[]; snappedCount: number } {
  if (beatTimes.length === 0) return { clips, snappedCount: 0 }

  let snappedCount = 0
  const findClosestBeat = (t: number): number | null => {
    let closest: number | null = null
    let minDiff = Infinity
    for (const b of beatTimes) {
      const diff = Math.abs(b - t)
      if (diff < minDiff) {
        minDiff = diff
        closest = b
      }
    }
    return minDiff <= toleranceSec ? closest : null
  }

  const modified = clips.map((c, i) => {
    if (c.kind === 'cut') return c
    let start = c.startSec
    let end = c.endSec

    // Don't snap start of first clip if it's 0
    if (i > 0) {
      const snappedStart = findClosestBeat(start)
      if (snappedStart !== null && snappedStart < end - 0.2) {
        start = snappedStart
        snappedCount++
      }
    }

    const snappedEnd = findClosestBeat(end)
    if (snappedEnd !== null && snappedEnd > start + 0.2) {
      end = snappedEnd
      snappedCount++
    }

    return { ...c, startSec: Number(start.toFixed(3)), endSec: Number(end.toFixed(3)) }
  })

  return { clips: modified, snappedCount }
}

/**
 * Build FFmpeg audio filter graph with music ducking under voice/captions.
 */
export function buildAudioDuckingFilter(options: {
  gameAudioInput: string
  musicInput?: string
  captions?: CaptionCue[]
  musicVolume?: number
}): { filter: string; audioOutLabel: string } {
  const { gameAudioInput, musicInput, captions = [], musicVolume = 0.6 } = options

  if (!musicInput) {
    return {
      filter: `[${gameAudioInput}]aresample=48000,aformat=sample_fmts=fltp[aout]`,
      audioOutLabel: '[aout]',
    }
  }

  // If captions exist, duck music volume during caption intervals
  if (captions.length > 0) {
    const duckedVol = (musicVolume * 0.25).toFixed(2)
    const normalVol = musicVolume.toFixed(2)
    
    // Build volume expression: if between any caption cue, use duckedVol, else normalVol
    const conditions = captions
      .map((c) => `between(t,${c.startSec.toFixed(2)},${c.endSec.toFixed(2)})`)
      .join('+')

    const volExpr = `if(${conditions},${duckedVol},${normalVol})`

    return {
      filter: `[${musicInput}]volume='${volExpr}':eval=frame[music_ducked];[${gameAudioInput}][music_ducked]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
      audioOutLabel: '[aout]',
    }
  }

  // Normal mix without ducking
  return {
    filter: `[${musicInput}]volume=${musicVolume.toFixed(2)}[mvol];[${gameAudioInput}][mvol]amix=inputs=2:duration=first[aout]`,
    audioOutLabel: '[aout]',
  }
}
