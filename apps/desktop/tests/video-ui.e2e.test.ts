/**
 * Video Studio AI interface in the REAL built app: create a project, import
 * real (ffmpeg-generated) footage, detect scenes, auto highlights, apply a
 * natural-language edit, (NEXUS_REAL_AI=1) ask the real Claude agent, export a
 * playable MP4. Native file dialogs are stubbed in the main process.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { _electron as electron } from 'playwright-core'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execCapture } from '../electron/agents/types.js'
import { ffmpegAvailable, resolveVideoBinaries, videoBinaryInfo } from '../electron/video/ffmpeg.js'

const OUT = join(__dirname, '..', 'out', 'main', 'index.js')
let tmp: string
let footage: string
let hasFfmpeg = false

describe.skipIf(!existsSync(OUT))('Video Studio AI UI (built app)', () => {
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-video-ui-'))
    await resolveVideoBinaries()
    hasFfmpeg = await ffmpegAvailable()
    if (!hasFfmpeg) return
    const info = videoBinaryInfo()
    const venc = info.encoder === 'libx264' ? ['-c:v', 'libx264', '-preset', 'ultrafast'] : ['-c:v', info.encoder]
    const aenc = ['-c:a', 'aac', '-strict', '-2']
    const red = join(tmp, 'red.mp4')
    const blue = join(tmp, 'blue.mp4')
    footage = join(tmp, 'gameplay.mp4')
    for (const [args, out] of [
      [['-y', '-f', 'lavfi', '-i', 'color=c=0x992222:size=640x360:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', ...venc, ...aenc, '-shortest', red], red],
      [['-y', '-f', 'lavfi', '-i', 'color=c=0x2244cc:size=640x360:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=3', ...venc, ...aenc, '-shortest', blue], blue],
      [['-y', '-i', red, '-i', blue, '-filter_complex', '[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]', '-map', '[v]', '-map', '[a]', ...venc, ...aenc, footage], footage],
    ] as const) {
      const res = await execCapture(info.ffmpeg, [...args], { timeoutMs: 120_000 })
      if (res.failed) throw new Error(`footage generation failed (${out}): ${res.stderr.slice(-300)}`)
    }
  }, 240_000)

  afterAll(async () => {
    for (let i = 0; i < 40; i++) { try { rmSync(tmp, { recursive: true, force: true }); return } catch { await new Promise((r) => setTimeout(r, 500)) } }
  }, 30_000)

  it('imports footage, edits by natural language and exports a playable MP4', async (ctx) => {
    if (!hasFfmpeg) ctx.skip()
    const outFile = join(tmp, 'trailer.mp4')
    const app = await electron.launch({ args: [join(__dirname, '..'), `--user-data-dir=${join(tmp, 'ud')}`], env: { ...process.env, NEXUS_USER_DATA: join(tmp, 'ud') } as Record<string, string> })
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await app.evaluate(({ dialog }, paths) => {
        const queue = [...paths]
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [queue.shift()!] })) as typeof dialog.showOpenDialog
      }, [footage, outFile])

      await page.getByRole('button', { name: 'Video Studio' }).first().click()
      await page.getByPlaceholder('Week 3 highlights').fill('E2E trailer')
      await page.getByRole('button', { name: 'Create', exact: true }).click()
      await page.getByText('E2E trailer').first().click()
      await page.getByRole('button', { name: 'Import footage…' }).click()
      await page.getByRole('button', { name: 'Detect scenes' }).click()
      await page.getByRole('button', { name: 'Auto highlights' }).waitFor({ state: 'visible' })
      await expectEnabled(page, 'Auto highlights')
      await page.getByRole('button', { name: 'Auto highlights' }).click()
      await page.getByText(/highlight clips added/).waitFor({ timeout: 20_000 })

      await page.getByLabel('Запрос AI-монтажа').fill('вертикальный формат')
      await page.getByRole('button', { name: 'Применить' }).click()
      await page.getByText(/вертикальный 1080×1920/).waitFor({ timeout: 10_000 })

      if (process.env.NEXUS_REAL_AI === '1') {
        await page.getByLabel('Запрос AI-монтажа').fill('оставь только первую сцену целиком, формат вертикальный')
        await page.getByRole('button', { name: 'Спросить агента' }).click()
        await page.getByText(/AI-монтаж:|не применена|limit|лимит/).waitFor({ timeout: 300_000 })
        console.log('[video-ui] agent status:', await page.getByText(/AI-монтаж:|не применена|limit|лимит/).first().textContent())
      }

      await page.getByRole('button', { name: 'Export' }).click()
      await page.getByText(/exported:|export failed/).waitFor({ timeout: 120_000 })
      console.log('[video-ui] export status:', await page.getByText(/exported:|export failed/).first().textContent())
      expect(await page.getByText(/exported:/).count()).toBeGreaterThan(0)
      expect(existsSync(outFile) && statSync(outFile).size > 1000).toBe(true)
      const probe = await execCapture(videoBinaryInfo().ffprobe, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', outFile], { timeoutMs: 30_000 })
      expect(probe.stdout).toMatch(/1080,1920/) // the NL edit really changed the render
    } finally {
      await app.close()
    }
  }, 600_000)
})

async function expectEnabled(page: import('playwright-core').Page, name: string) {
  const btn = page.getByRole('button', { name })
  for (let i = 0; i < 80 && (await btn.isDisabled()); i++) await page.waitForTimeout(250)
  expect(await btn.isDisabled()).toBe(false)
}
