/**
 * Generate a demo AI-edited video through the REAL NEXUS pipeline and save it
 * to the user's Videos folder (no cleanup — this artifact is the deliverable).
 * Run: npx vitest run tests/export-demo.test.ts
 */
import { test, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, existsSync, statSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  resolveVideoBinaries, videoBinaryInfo, ffmpegAvailable, probeAsset,
  detectSceneCuts, cutsToScenes, parseSrt, exportTimeline,
} from '../electron/video/ffmpeg.js'
import { execCapture } from '../electron/agents/types.js'
import type { VideoAsset, VideoProject } from '@nexus/shared'

test('export demo video', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'nexus-demo-export-'))
  // the PATH build is ancient (no testsrc2) — prefer the modern app-bundled one
  const capcutDir = join(process.env['LOCALAPPDATA'] ?? '', 'CapCut', 'Apps')
  let capcut: string | undefined
  try {
    for (const ver of readdirSync(capcutDir)) {
      const candidate = join(capcutDir, ver, 'ffmpeg.exe')
      if (existsSync(candidate)) capcut = candidate
    }
  } catch { /* not installed */ }
  await resolveVideoBinaries(capcut ? [capcut] : [])
  const info = videoBinaryInfo()
  console.log('[demo] ffmpeg:', info.ffmpeg, '| encoder:', info.encoder, '| burn:', info.canBurnCaptions)
  expect(await ffmpegAvailable()).toBe(true)

  const ff = info.ffmpeg
  const run = async (args: string[]): Promise<void> => {
    const r = await execCapture(ff, args, { timeoutMs: 180_000 })
    if (r.failed) throw new Error(`ffmpeg failed: ${(r.stderr || r.stdout).slice(-300)}`)
  }

  // three synthetic "gameplay" scenes with motion + distinct colors + audio
  const sceneA = join(tmp, 'sceneA.mp4')
  const sceneB = join(tmp, 'sceneB.mp4')
  const sceneC = join(tmp, 'sceneC.mp4')
  const enc = info.encoder === 'libx264' ? ['-c:v', 'libx264', '-preset', 'ultrafast'] : ['-c:v', info.encoder]
  const encA = info.encoder === 'libx264' ? ['-c:v', 'libx264', '-preset', 'ultrafast'] : ['-c:v', info.encoder]
  await run(['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8', ...encA, '-c:a', 'aac', '-strict', '-2', '-shortest', sceneA])
  await run(['-y', '-f', 'lavfi', '-i', 'color=c=crimson:size=1280x720:rate=30:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=8', ...encA, '-c:a', 'aac', '-strict', '-2', '-shortest', sceneB])
  await run(['-y', '-f', 'lavfi', '-i', 'color=c=teal:size=1280x720:rate=30:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=8', ...encA, '-c:a', 'aac', '-strict', '-2', '-shortest', sceneC])

  // concat into one 24s "gameplay session"
  const footage = join(tmp, 'gameplay.mp4')
  await run(['-y', '-i', sceneA, '-i', sceneB, '-i', sceneC, '-filter_complex', '[0:v][0:a][1:v][1:a][2:v][2:a]concat=n=3:v=1:a=1[v][a]', '-map', '[v]', '-map', '[a]', ...encA, '-c:a', 'aac', '-strict', '-2', footage])

  // the pipeline: probe → scene detection → timeline → export
  const probe = await probeAsset(footage)
  console.log('[demo] footage:', probe.durationSec.toFixed(1) + 's', `${probe.width}x${probe.height}`, 'fps', probe.fps.toFixed(0))
  const cuts = await detectSceneCuts(footage, 0.25)
  const scenes = cutsToScenes(cuts, probe.durationSec)
  console.log('[demo] scenes detected:', scenes.length, '@', cuts.map((c) => c.timeSec.toFixed(1)).join(', '))

  const assets = new Map<string, VideoAsset>([
    ['demo', { id: 'demo', path: footage, durationSec: probe.durationSec, width: probe.width, height: probe.height, fps: probe.fps, hasAudio: true, addedAt: '' }],
  ])

  const srtPath = join(tmp, 'captions.srt')
  writeFileSync(srtPath, '1\n00:00:00,200 --> 00:00:02,500\nNEXUS AI-монтаж: демо-ролик\n\n2\n00:00:03,000 --> 00:00:06,000\nСцены найдены автоматически (FFmpeg)\n\n3\n00:00:07,000 --> 00:00:10,000\nЗум-акцент на лучшей сцене\n\n4\n00:00:11,000 --> 00:00:15,000\nЭкспорт 1080x1920 — TikTok/Shorts\n')

  const project: VideoProject = {
    id: 'demo', name: 'AI montage demo', assetIds: ['demo'],
    scenes,
    clips: scenes.slice(0, 4).map((s, i) => ({
      id: `clip-${i}`, assetId: 'demo', startSec: s.startSec,
      endSec: Math.min(s.startSec + 4, s.endSec),
      kind: i === 2 ? 'highlight' : 'keep', zoom: i === 2 ? 1.5 : 1,
    })),
    captions: parseSrt('1\n00:00:00,200 --> 00:00:02,500\nNEXUS AI-монтаж: демо-ролик\n\n2\n00:00:03,000 --> 00:00:06,000\nСцены найдены автоматически (FFmpeg)\n\n3\n00:00:07,000 --> 00:00:10,000\nЗум-акцент на лучшей сцене\n\n4\n00:00:11,000 --> 00:00:15,000\nЭкспорт 1080x1920 — TikTok/Shorts\n'),
    exportFormat: 'tiktok', createdAt: '', updatedAt: '',
  }

  const outDir = join(process.env['USERPROFILE'] ?? tmp, 'Videos')
  try { readdirSync(outDir) } catch { writeFileSync(outDir, ''); } // ensure exists probe
  const out = join(outDir, 'NEXUS-AI-montage-demo.mp4')
  const res = await exportTimeline({ project, assets, captionsSrtPath: srtPath, outPath: out })
  console.log('[demo] export ok:', res.ok, '| burned:', res.captionsBurned, '| sidecar:', res.srtSidecarPath ?? '-', res.ok ? `(${(statSync(out).size / 1e6).toFixed(1)} MB)` : `error: ${res.error?.slice(-200)}`)
  expect(res.ok).toBe(true)

  const outProbe = await probeAsset(out)
  console.log('[demo] final:', `${outProbe.width}x${outProbe.height}`, outProbe.durationSec.toFixed(1) + 's', '→', out)

  rmSync(tmp, { recursive: true, force: true })
  expect(existsSync(out)).toBe(true)
  expect(outProbe.width).toBe(1080)
  expect(outProbe.height).toBe(1920)
}, 300_000)
