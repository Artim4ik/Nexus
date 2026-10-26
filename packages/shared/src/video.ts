/**
 * Video Factory model: footage → scenes → timeline → export.
 * Rendering is local FFmpeg; transcription is optional (faster-whisper bridge
 * or imported SRT).
 */
import { z } from 'zod'

export const VideoAsset = z.object({
  id: z.string(),
  path: z.string(),
  durationSec: z.number(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number(),
  hasAudio: z.boolean().default(true),
  addedAt: z.string(),
})
export type VideoAsset = z.infer<typeof VideoAsset>

export const SceneBoundary = z.object({
  startSec: z.number(),
  endSec: z.number(),
  /** ffmpeg scene-change score 0..1 */
  score: z.number().default(0),
})
export type SceneBoundary = z.infer<typeof SceneBoundary>

export const ClipKind = z.enum(['keep', 'cut', 'highlight'])
export type ClipKind = z.infer<typeof ClipKind>

export const ClipTransition = z.object({
  type: z.enum(['xfade', 'fade_black', 'wipeleft', 'none']).default('none'),
  durationSec: z.number().default(0.5),
})
export type ClipTransition = z.infer<typeof ClipTransition>

export const TimelineClip = z.object({
  id: z.string(),
  assetId: z.string(),
  startSec: z.number(),
  endSec: z.number(),
  kind: ClipKind.default('keep'),
  /** punch-in zoom factor 1..3 applied during this clip */
  zoom: z.number().min(1).max(3).default(1),
  label: z.string().optional(),
  /** playback speed ramp factor, e.g. 0.5 (slow-mo) or 2.0 (fast-forward) */
  speed: z.number().min(0.25).max(4).optional(),
  /** transition to next clip */
  transition: ClipTransition.optional(),
  /** visual effect applied to clip */
  effect: z.enum(['shake', 'zoom_in', 'flash', 'none']).optional(),
  /** virality / excitement score 0..100 */
  viralityScore: z.number().min(0).max(100).optional(),
})
export type TimelineClip = z.infer<typeof TimelineClip>

export const WordTiming = z.object({
  word: z.string(),
  startSec: z.number(),
  endSec: z.number(),
})
export type WordTiming = z.infer<typeof WordTiming>

export const CaptionCue = z.object({
  id: z.string(),
  startSec: z.number(),
  endSec: z.number(),
  text: z.string(),
  words: z.array(WordTiming).optional(),
  style: z.enum(['karaoke', 'pop', 'clean']).optional(),
})
export type CaptionCue = z.infer<typeof CaptionCue>

export const MusicTrackConfig = z.object({
  path: z.string(),
  title: z.string().optional(),
  volume: z.number().min(0).max(1).default(0.6),
  ducking: z.boolean().default(true),
  bpm: z.number().optional(),
  beatTimes: z.array(z.number()).default([]),
})
export type MusicTrackConfig = z.infer<typeof MusicTrackConfig>

export const ProjectRevision = z.object({
  id: z.string(),
  label: z.string(),
  timestamp: z.string(),
  clips: z.array(TimelineClip),
})
export type ProjectRevision = z.infer<typeof ProjectRevision>

export const VideoProject = z.object({
  id: z.string(),
  name: z.string(),
  assetIds: z.array(z.string()).default([]),
  scenes: z.array(SceneBoundary).default([]),
  clips: z.array(TimelineClip).default([]),
  captions: z.array(CaptionCue).default([]),
  music: MusicTrackConfig.optional(),
  revisions: z.array(ProjectRevision).optional(),
  appliedTemplate: z.string().optional(),
  exportFormat: z.enum(['tiktok', 'shorts', 'reels', 'landscape']).default('tiktok'),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type VideoProject = z.infer<typeof VideoProject>

/** Timeline validation: ordered, non-overlapping, within asset duration. */
export function validateTimeline(
  clips: TimelineClip[],
  assets: Map<string, VideoAsset>,
): string[] {
  const errors: string[] = []
  clips.forEach((c, i) => {
    if (c.endSec <= c.startSec) errors.push(`clip ${c.id}: end <= start`)
    const asset = assets.get(c.assetId)
    if (!asset) errors.push(`clip ${c.id}: unknown asset ${c.assetId}`)
    else if (c.endSec > asset.durationSec + 0.05)
      errors.push(`clip ${c.id}: exceeds asset duration`)
    const prev = clips[i - 1]
    if (prev && prev.assetId === c.assetId && c.startSec < prev.endSec)
      errors.push(`clip ${c.id}: overlaps previous clip on same asset`)
  })
  return errors
}
