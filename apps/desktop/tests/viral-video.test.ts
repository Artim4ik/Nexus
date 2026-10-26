import { describe, it, expect } from 'vitest'
import { getCaptureArgs } from '../electron/video/window-recorder.js'
import { generateAssCaptions, estimateWordTimings, formatAssTime } from '../electron/video/transcription.js'
import { snapClipsToBeatGrid, buildAudioDuckingFilter, BUILTIN_TRACKS } from '../electron/video/music-sync.js'
import { scoreMoments, applyTemplate, recordRevision, revertRevision } from '../electron/video/templates.js'
import { buildExportArgs } from '../electron/video/ffmpeg.js'
import { applyNlEdit } from '../electron/video/nl-edit.js'
import type { VideoProject, VideoAsset, CaptionCue, TimelineClip } from '@nexus/shared'

describe('STEP 3: Viral Video Pipeline', () => {
  const dummyAsset: VideoAsset = {
    id: 'a1',
    path: '/path/to/gameplay.mp4',
    durationSec: 45,
    width: 1920,
    height: 1080,
    fps: 60,
    hasAudio: true,
    addedAt: new Date().toISOString(),
  }

  const assetsMap = new Map<string, VideoAsset>([['a1', dummyAsset]])

  const baseProject: VideoProject = {
    id: 'p1',
    name: 'Playtest Video',
    assetIds: ['a1'],
    scenes: [
      { startSec: 0, endSec: 5, score: 0.3 },
      { startSec: 5, endSec: 12, score: 0.8 },
      { startSec: 12, endSec: 25, score: 0.4 },
      { startSec: 25, endSec: 40, score: 0.9 },
    ],
    clips: [
      { id: 'c1', assetId: 'a1', startSec: 0, endSec: 10, kind: 'keep', zoom: 1 },
      { id: 'c2', assetId: 'a1', startSec: 10, endSec: 20, kind: 'highlight', zoom: 1.2 },
    ],
    captions: [],
    exportFormat: 'tiktok',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }

  describe('Window & Screen Recorder', () => {
    it('generates correct gdigrab capture args on Windows', () => {
      const args = getCaptureArgs({
        platform: 'win32',
        fps: 60,
        windowTitle: 'Roblox Studio',
        outPath: 'C:/out/rec.mp4',
        encoder: 'libx264',
      })
      expect(args).toContain('-f')
      expect(args).toContain('gdigrab')
      expect(args).toContain('title=Roblox Studio')
      expect(args).toContain('-framerate')
      expect(args).toContain('60')
    })

    it('generates correct avfoundation capture args on macOS', () => {
      const args = getCaptureArgs({
        platform: 'darwin',
        fps: 30,
        windowTitle: 'Roblox Studio',
        outPath: '/tmp/rec.mp4',
        encoder: 'libx264',
      })
      expect(args).toContain('-f')
      expect(args).toContain('avfoundation')
      expect(args).toContain('1:none')
    })
  })

  describe('Transcription & Animated ASS Captions', () => {
    it('formats ASS timestamp correctly', () => {
      expect(formatAssTime(0)).toBe('0:00:00.00')
      expect(formatAssTime(65.45)).toBe('0:01:05.45')
      expect(formatAssTime(3661.2)).toBe('1:01:01.20')
    })

    it('estimates word-level timings from cue text', () => {
      const cue: CaptionCue = {
        id: 'c1',
        startSec: 2.0,
        endSec: 4.0,
        text: 'Insane Roblox clutch',
      }
      const words = estimateWordTimings(cue)
      expect(words.length).toBe(3)
      expect(words[0]?.word).toBe('Insane')
      expect(words[0]?.startSec).toBeCloseTo(2.0)
      expect(words[2]?.word).toBe('clutch')
      expect(words[2]?.endSec).toBeCloseTo(4.0)
    })

    it('generates styled ASS captions with pop-in highlight and safe zones', () => {
      const cues: CaptionCue[] = [
        {
          id: 'c1',
          startSec: 1.0,
          endSec: 2.5,
          text: 'NO WAY BRO',
        },
      ]
      const ass = generateAssCaptions(cues, { marginV: 320 })
      expect(ass).toContain('[Script Info]')
      expect(ass).toContain('[V4+ Styles]')
      expect(ass).toContain('MarginV,')
      expect(ass).toContain('320') // Safe zone for TikTok
      expect(ass).toContain('Dialogue:')
      expect(ass).toContain('NO')
      expect(ass).toContain('WAY')
      expect(ass).toContain('BRO')
      expect(ass).toContain('\\fscx112') // Pop-in scale highlight
    })
  })

  describe('Beat Detection, Sync & Ducking', () => {
    it('exposes built-in royalty-free tracks', () => {
      expect(BUILTIN_TRACKS.length).toBeGreaterThanOrEqual(3)
      expect(BUILTIN_TRACKS.some((t) => t.id === 'cyber-pulse')).toBe(true)
      expect(BUILTIN_TRACKS.every((t) => t.license.includes('Monetization') || t.license.includes('Safe'))).toBe(true)
    })

    it('snaps clip cuts to the nearest beat', () => {
      const clips: TimelineClip[] = [
        { id: 'c1', assetId: 'a1', startSec: 0, endSec: 3.8, kind: 'keep', zoom: 1 },
        { id: 'c2', assetId: 'a1', startSec: 3.8, endSec: 8.2, kind: 'highlight', zoom: 1.2 },
      ]
      const beatTimes = [0, 2.0, 4.0, 6.0, 8.0, 10.0]
      const { clips: snapped, snappedCount } = snapClipsToBeatGrid(clips, beatTimes, 0.4)
      expect(snappedCount).toBeGreaterThan(0)
      expect(snapped[0]?.endSec).toBe(4.0)
      expect(snapped[1]?.startSec).toBe(4.0)
      expect(snapped[1]?.endSec).toBe(8.0)
    })

    it('builds audio ducking filter lowering music during speech', () => {
      const captions: CaptionCue[] = [
        { id: 'c1', startSec: 1.0, endSec: 3.0, text: 'Hello' },
      ]
      const res = buildAudioDuckingFilter({
        gameAudioInput: '0:a',
        musicInput: '1:a',
        captions,
        musicVolume: 0.6,
      })
      expect(res.filter).toContain('volume=')
      expect(res.filter).toContain('between(t,1.00,3.00)')
      expect(res.filter).toContain('amix=inputs=2')
    })
  })

  describe('Viral Templates & Moment Scoring', () => {
    it('scores moments based on motion and audio peaks', () => {
      const moments = scoreMoments(baseProject.scenes, [6.5, 7.0, 26.0], 45)
      expect(moments.length).toBe(4)
      // Scenes with loudness peaks have higher score
      const top = moments[0]!
      expect(top.viralityScore).toBeGreaterThan(50)
    })

    it('applies TikTok Hook (3s hook + 3 highlights + CTA) template', () => {
      const res = applyTemplate(baseProject, assetsMap, 'tiktok_hook', [6.0, 26.0])
      expect(res.project.exportFormat).toBe('tiktok')
      expect(res.project.appliedTemplate).toBe('tiktok_hook')
      expect(res.project.clips.length).toBeGreaterThanOrEqual(2)
      // 3s hook has punch-in zoom
      expect(res.project.clips[0]?.zoom).toBe(1.35)
      expect(res.project.clips[0]?.label).toBe('3s Hook')
      // CTA caption added
      expect(res.project.captions.some((c) => c.text.includes('PART 2'))).toBe(true)
      // Revision saved
      expect(res.project.revisions?.length).toBe(1)
    })

    it('applies Update Trailer 30s template', () => {
      const res = applyTemplate(baseProject, assetsMap, 'trailer_30s', [2.0, 6.0, 15.0, 27.0])
      expect(res.project.appliedTemplate).toBe('trailer_30s')
      expect(res.project.captions.some((c) => c.text.includes('PLAY NOW'))).toBe(true)
    })

    it('applies Meme Edit template with slow-mo and shake', () => {
      const res = applyTemplate(baseProject, assetsMap, 'meme_edit', [7.0])
      expect(res.project.appliedTemplate).toBe('meme_edit')
      const punchline = res.project.clips.find((c) => c.label === 'Meme Punchline')
      expect(punchline).toBeDefined()
      expect(punchline?.speed).toBe(0.5)
      expect(punchline?.effect).toBe('shake')
    })

    it('records and reverts revisions cleanly (non-destructive undo)', () => {
      const initialClips = [...baseProject.clips]
      const revved = recordRevision(baseProject, 'Before test')
      expect(revved.revisions?.length).toBe(1)
      const modified: VideoProject = {
        ...revved,
        clips: [{ id: 'new-c', assetId: 'a1', startSec: 0, endSec: 5, kind: 'keep', zoom: 1 }],
      }
      const restored = revertRevision(modified, revved.revisions![0]!.id)
      expect(restored.clips).toEqual(initialClips)
    })
  })

  describe('Export Arguments & FFmpeg Filter Assembly', () => {
    it('builds export args with speed ramping and ass captions', () => {
      const proj: VideoProject = {
        ...baseProject,
        clips: [
          { id: 'c1', assetId: 'a1', startSec: 1, endSec: 4, kind: 'keep', zoom: 1.2, speed: 1.5 },
        ],
      }
      const args = buildExportArgs({
        project: proj,
        assets: assetsMap,
        captionsPath: '/tmp/subs.ass',
        outPath: '/tmp/out.mp4',
      })
      const cmd = args.join(' ')
      expect(cmd).toContain('setpts=0.667*PTS')
      expect(cmd).toContain('atempo=1.500')
      expect(cmd).toContain("ass='/tmp/subs.ass'")
      expect(cmd).toContain('crop=1080:1920')
    })
  })

  describe('Natural Language Commands for Viral Features', () => {
    it('handles faster and slower commands', () => {
      const faster = applyNlEdit(baseProject, assetsMap, 'сделай быстрее')
      expect(faster.ok).toBe(true)
      expect(faster.project.clips[0]?.speed).toBeGreaterThan(1.0)

      const slower = applyNlEdit(baseProject, assetsMap, 'сделай slow-mo')
      expect(slower.ok).toBe(true)
      expect(slower.project.clips[0]?.speed).toBeLessThan(1.0)
    })

    it('handles viral template request in Russian', () => {
      const res = applyNlEdit(baseProject, assetsMap, 'сделай шаблон тикток с хуком')
      expect(res.ok).toBe(true)
      expect(res.project.appliedTemplate).toBe('tiktok_hook')
      expect(res.project.clips[0]?.zoom).toBe(1.35)
    })

    it('handles undo command', () => {
      const initial = recordRevision(baseProject, 'First step')
      const modified: VideoProject = {
        ...initial,
        clips: [{ id: 'c99', assetId: 'a1', startSec: 0, endSec: 2, kind: 'keep', zoom: 1 }],
      }
      const undone = applyNlEdit(modified, assetsMap, 'отмени последнее действие')
      expect(undone.ok).toBe(true)
      expect(undone.project.clips.length).toBe(2)
    })
  })
})
