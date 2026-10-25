import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { existsSync } from 'node:fs'
import { StudioMcpClient, studioMcpBatPath } from '../electron/mcp/studio-client.js'

const HAS_BAT = existsSync(studioMcpBatPath())
const d = HAS_BAT ? describe : describe.skip

let studio: StudioMcpClient

d('probe screen_capture return', () => {
  beforeAll(async () => {
    studio = new StudioMcpClient()
    await studio.connect()
  }, 90_000)
  afterAll(async () => { await studio.disconnect() })

  it('captures one frame and reports the content shape', async () => {
    const studios = (await studio.callTool('list_roblox_studios', {})) as Array<{ type: string; text?: string }>
    const parsed = JSON.parse(studios[0]?.text ?? '{}') as { studios?: Array<{ id: string; name: string | null }> }
    // prefer the named instance (an actual open place)
    const pick = parsed.studios?.find((s) => s.name) ?? parsed.studios?.[0]
    console.log('[cap] studio:', pick?.id, '|', pick?.name)
    const sid = pick?.id ?? ''
    const raw = await studio.callTool('screen_capture', { capture_id: 'ScreenCapture_dbg', studio_id: sid })
    const content = raw as Array<{ type: string; text?: string; data?: string; mimeType?: string }>
    console.log('[cap] content types:', content.map((c) => c.type).join(','))
    for (const c of content) {
      if (c.type === 'image') {
        console.log('[cap] image mime:', c.mimeType, '| base64 bytes:', (c.data ?? '').length)
      } else {
        console.log('[cap] text:', (c.text ?? '').slice(0, 300))
      }
    }
    expect(content.length).toBeGreaterThan(0)
  }, 90_000)
})
