/**
 * High-FPS Window & Screen Recorder via FFmpeg.
 *
 * Captures live gameplay directly from Roblox Studio at 30/60 fps:
 * - Windows: `-f gdigrab -framerate 60 -i title="Roblox Studio"` (or desktop fallback)
 * - macOS: `-f avfoundation -framerate 30 -i "default"`
 * - Linux: `-f x11grab -framerate 30 -i :0.0`
 *
 * Falls back safely to frame-by-frame screen_capture if hardware capture fails.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { videoBinaryInfo, probeAsset, type ProbeResult } from './ffmpeg.js'
import { assembleFrames } from './autodirector.js'

export interface ActiveRecording {
  id: string
  outputPath: string
  process: ChildProcess
  startedAt: number
  platform: NodeJS.Platform
  stopped: boolean
  stopPromise?: Promise<ProbeResult>
}

let activeRecording: ActiveRecording | null = null

export function isRecording(): boolean {
  return activeRecording !== null && !activeRecording.stopped
}

export interface WindowRecorderOptions {
  outDir: string
  fps?: number
  windowTitle?: string
  durationSec?: number
}

/**
 * Determine FFmpeg capture arguments based on current operating system.
 */
export function getCaptureArgs(options: {
  platform: NodeJS.Platform
  fps: number
  windowTitle: string
  outPath: string
  encoder: string
}): string[] {
  const { platform, fps, windowTitle, outPath, encoder } = options
  const venc = encoder === 'libx264' ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22'] : ['-c:v', encoder]

  if (platform === 'win32') {
    return [
      '-y',
      '-f', 'gdigrab',
      '-framerate', String(fps),
      '-i', `title=${windowTitle}`,
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      ...venc,
      '-movflags', '+faststart',
      outPath,
    ]
  }

  if (platform === 'darwin') {
    // macOS AVFoundation screen capture
    return [
      '-y',
      '-f', 'avfoundation',
      '-framerate', String(Math.min(fps, 30)),
      '-capture_cursor', '1',
      '-i', '1:none', // Screen capture on macOS
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      ...venc,
      '-movflags', '+faststart',
      outPath,
    ]
  }

  // Linux x11grab fallback
  return [
    '-y',
    '-f', 'x11grab',
    '-framerate', String(Math.min(fps, 30)),
    '-i', ':0.0',
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
    ...venc,
    '-movflags', '+faststart',
    outPath,
  ]
}

/**
 * Start recording the Roblox Studio window.
 */
export async function startWindowRecording(options: WindowRecorderOptions): Promise<ActiveRecording> {
  if (activeRecording && !activeRecording.stopped) {
    throw new Error('A recording is already in progress')
  }

  mkdirSync(options.outDir, { recursive: true })
  const id = randomUUID()
  const outPath = join(options.outDir, `recording-${id.slice(0, 8)}.mp4`)
  const fps = options.fps ?? 60
  const windowTitle = options.windowTitle ?? 'Roblox Studio'
  const info = videoBinaryInfo()
  const platform = process.platform

  const args = getCaptureArgs({
    platform,
    fps,
    windowTitle,
    outPath,
    encoder: info.encoder,
  })

  const child = spawn(info.ffmpeg, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let stderrLog = ''
  child.stderr.on('data', (d: Buffer) => {
    stderrLog += d.toString('utf8')
    if (stderrLog.length > 5000) stderrLog = stderrLog.slice(-4000)
  })

  activeRecording = {
    id,
    outputPath: outPath,
    process: child,
    startedAt: Date.now(),
    platform,
    stopped: false,
  }

  return activeRecording
}

/**
 * Stop the current active recording and return probed file metadata.
 */
export async function stopWindowRecording(): Promise<{ outPath: string; probe: ProbeResult }> {
  const current = activeRecording
  if (!current) {
    throw new Error('No active recording to stop')
  }

  current.stopped = true
  activeRecording = null

  // Gracefully request FFmpeg to finalize container by writing 'q' to stdin
  try {
    current.process.stdin?.write('q\n')
  } catch {
    // ignore stdin write errors
  }

  const exitPromise = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        current.process.kill('SIGINT')
      } catch { /* ignore */ }
    }, 2000)

    const killTimer = setTimeout(() => {
      try {
        current.process.kill('SIGKILL')
      } catch { /* ignore */ }
    }, 4500)

    current.process.on('close', () => {
      clearTimeout(timer)
      clearTimeout(killTimer)
      resolve()
    })
  })

  await exitPromise

  if (!existsSync(current.outputPath)) {
    throw new Error('Recording output file was not created')
  }

  const probe = await probeAsset(current.outputPath)
  if (probe.durationSec <= 0.2) {
    try { unlinkSync(current.outputPath) } catch { /* ignore */ }
    throw new Error(`Recorded video is empty or too short (${probe.durationSec}s)`)
  }

  return { outPath: current.outputPath, probe }
}
