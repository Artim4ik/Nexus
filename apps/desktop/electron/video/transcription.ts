/**
 * Word-Level Transcription & Animated ASS Captions for TikTok / Shorts.
 *
 * Produces Advanced SubStation Alpha (.ass) subtitles with:
 * - Word-level karaoke / pop-in highlight timing (`{\k...}`)
 * - 9:16 safe margins (MarginV=300 to avoid TikTok/Shorts UI overlays)
 * - High-contrast styling (bold font, thick dark outline, vibrant highlight)
 * - Support for faster-whisper Python bridge or SRT-to-ASS conversion.
 */
import { writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execCapture } from '../agents/types.js'
import type { CaptionCue, WordTiming } from '@nexus/shared'

export interface AssOptions {
  playResX?: number
  playResY?: number
  fontSize?: number
  primaryColor?: string // BGR hex format, e.g. &H00FFFFFF (White)
  highlightColor?: string // BGR hex format, e.g. &H0000FFFF (Yellow)
  outlineColor?: string
  outlineWidth?: number
  marginV?: number
  fontName?: string
}

const DEFAULT_ASS_OPTIONS: Required<AssOptions> = {
  playResX: 1080,
  playResY: 1920,
  fontSize: 54,
  fontName: 'Arial',
  primaryColor: '&H00FFFFFF', // White
  highlightColor: '&H0000FFFF', // Vibrant Yellow
  outlineColor: '&H00000000', // Black
  outlineWidth: 4,
  marginV: 320, // Keep above TikTok bottom UI (320px from bottom in 1920p)
}

/** Formats seconds into ASS timestamp `H:MM:SS.cs` */
export function formatAssTime(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const cs = Math.round((seconds % 1) * 100)
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/**
 * Split text cue into word timings if individual word timings are missing.
 */
export function estimateWordTimings(cue: CaptionCue): WordTiming[] {
  if (cue.words && cue.words.length > 0) return cue.words
  const words = cue.text.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const duration = Math.max(0.1, cue.endSec - cue.startSec)
  const wordDuration = duration / words.length
  return words.map((word, i) => ({
    word,
    startSec: cue.startSec + i * wordDuration,
    endSec: cue.startSec + (i + 1) * wordDuration,
  }))
}

/**
 * Generate full ASS file content with styles and karaoke/pop-in events.
 */
export function generateAssCaptions(cues: CaptionCue[], options?: AssOptions): string {
  const opts = { ...DEFAULT_ASS_OPTIONS, ...options }

  const header = `[Script Info]
Title: NEXUS Viral TikTok Captions
ScriptType: v4.00+
WrapStyle: 0
ScaledBorderAndShadow: yes
PlayResX: ${opts.playResX}
PlayResY: ${opts.playResY}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${opts.fontName},${opts.fontSize},${opts.primaryColor},${opts.highlightColor},${opts.outlineColor},&H80000000,-1,0,0,0,100,100,0,0,1,${opts.outlineWidth},2,2,40,40,${opts.marginV},1
Style: Highlight,${opts.fontName},${opts.fontSize},${opts.highlightColor},${opts.primaryColor},${opts.outlineColor},&H80000000,-1,0,0,0,108,108,0,0,1,${opts.outlineWidth + 1},2,2,40,40,${opts.marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`

  const dialogueLines: string[] = []

  for (const cue of cues) {
    const words = estimateWordTimings(cue)
    if (words.length === 0) continue

    // For viral TikTok pop-in effect: emit an event for each active word,
    // where the active word is in Highlight color and scaled up slightly.
    for (let activeIdx = 0; activeIdx < words.length; activeIdx++) {
      const activeWord = words[activeIdx]!
      const lineStart = activeWord.startSec
      const lineEnd = activeWord.endSec

      // Build text with active word highlighted
      const renderedWords = words.map((w, idx) => {
        if (idx === activeIdx) {
          // Highlighted active word with pop-in scale
          return `{\\c${opts.highlightColor}\\t(0,100,\\fscx112\\fscy112)}${w.word.toUpperCase()}{\\r}`
        }
        return `{\\c${opts.primaryColor}}${w.word.toUpperCase()}`
      }).join(' ')

      dialogueLines.push(
        `Dialogue: 0,${formatAssTime(lineStart)},${formatAssTime(lineEnd)},Default,,0,0,${opts.marginV},,${renderedWords}`
      )
    }
  }

  return header + dialogueLines.join('\n') + '\n'
}

/**
 * Transcribe an audio/video file using Python's faster-whisper module.
 * Returns structured cues with exact word-level timings.
 */
export async function transcribeWithFasterWhisper(
  mediaPath: string,
  modelName = 'base',
): Promise<CaptionCue[]> {
  const pyCode = `
import json, sys
from faster_whisper import WhisperModel

model = WhisperModel("${modelName}", device="auto", compute_type="auto")
segments, info = model.transcribe("${mediaPath.replaceAll('\\', '/')}", word_timestamps=True)

out = []
for seg in segments:
    words = []
    if seg.words:
        for w in seg.words:
            words.append({"word": w.word.strip(), "startSec": round(w.start, 3), "endSec": round(w.end, 3)})
    out.append({
        "id": str(seg.id),
        "startSec": round(seg.start, 3),
        "endSec": round(seg.end, 3),
        "text": seg.text.strip(),
        "words": words
    })

print(json.dumps(out))
`
  const res = await execCapture('python', ['-c', pyCode], { timeoutMs: 180_000 })
  if (res.failed) {
    throw new Error(`faster-whisper transcription failed: ${res.stderr.slice(-500)}`)
  }

  try {
    const raw = JSON.parse(res.stdout) as CaptionCue[]
    return raw
  } catch (err) {
    throw new Error(`Failed to parse faster-whisper output: ${String(err)}`)
  }
}
