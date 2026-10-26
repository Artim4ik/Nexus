/**
 * LIVE Roblox Studio MCP verification over the REAL stdio bridge
 * (%LOCALAPPDATA%\Roblox\mcp.bat).
 *
 * Env-gated: skips with a clear message when the bridge is absent.
 * When it runs, this is a REAL Studio session — no mocks, no simulated
 * results. If Studio is closed the bridge may still start; the test then
 * reports honestly which operations the live server accepts.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { existsSync } from 'node:fs'
import { StudioMcpClient, studioMcpBatPath } from '../electron/mcp/studio-client.js'

const HAS_BAT = existsSync(studioMcpBatPath())
const d = HAS_BAT ? describe : describe.skip

let studio: StudioMcpClient

d('live Studio MCP (stdio mcp.bat)', () => {
  beforeAll(async () => {
    studio = new StudioMcpClient()
  }, 60_000)

  afterAll(async () => {
    if (studio) await studio.disconnect()
  })

  it('connects over stdio and discovers the real tool list', async () => {
    const conn = await studio.connect()
    console.log('[studio-stdio] state:', conn.state, '| tools:', conn.tools.join(', '))
    expect(conn.state).toBe('connected')
    expect(conn.tools.length).toBeGreaterThan(5)
    // the live bridge's known tool set (probed 2026-10-25)
    expect(conn.tools).toContain('search_game_tree')
    expect(conn.tools).toContain('script_read')
    expect(conn.tools).toContain('multi_edit')
    expect(conn.tools).toContain('inspect_instance')
  }, 90_000)

  // live external app: answers can lag while Studio is busy — wait for readiness
  it('reads the live studio state / hierarchy and the answer parses', { timeout: 90_000 }, async (ctx: { skip(): void }) => {
    let tree: Array<{ type: string; text?: string }> = []
    const start = Date.now()
    let lastErr: unknown
    while (Date.now() - start < 45_000) {
      try {
        tree = (await studio.getHierarchy()) as Array<{ type: string; text?: string }>
        if (Array.isArray(tree) && tree.length > 0) break
      } catch (e) {
        // the bridge is alive but no Studio instance is attached right now —
        // an environment condition, not a code failure; report and skip
        if (String(e).includes('No Roblox Studio instances are connected')) {
          console.log('[studio-stdio] bridge alive, but no Studio instance connected — live-session check skipped')
          ctx.skip()
          return
        }
        lastErr = e
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
    if (tree.length === 0 && lastErr) throw lastErr

    const text = Array.isArray(tree) ? tree.map((c) => c.text ?? '').join('\n') : ''
    console.log('[studio-stdio] hierarchy sample:', text.slice(0, 300))
    // live bridge returns either a JSON node array or a "datamodel_type is
    // required" style message — both prove a parsed round trip, but a real
    // session in Edit mode must list the DataModel root
    const parsed = /"className"\s*:\s*"DataModel"/.test(text) || /DataModel/.test(text)
    expect(text.length).toBeGreaterThan(0)
    expect(parsed).toBe(true)
  })

  it('resolves NEXUS operations to the real tool names', () => {
    expect(studio.resolveTool('getHierarchy')).toBe('search_game_tree')
    expect(studio.resolveTool('getInstance')).toBe('inspect_instance')
    expect(studio.resolveTool('getSource')).toBe('script_read')
    expect(studio.resolveTool('setSource')).toBe('multi_edit')
    // operations the real bridge does not expose must fail honestly
    expect(() => studio.resolveTool('setProperty')).toThrow(/does not expose a tool for "setProperty"/)
    expect(() => studio.resolveTool('deleteInstance')).toThrow(/does not expose a tool for "deleteInstance"/)
  }, 30_000)
})

if (!HAS_BAT) {
  describe('live Studio MCP (stdio mcp.bat)', () => {
    it('SKIPPED: bridge not found', () => {
      console.log(`[studio-stdio] SKIPPED — ${studioMcpBatPath()} does not exist on this machine`)
    })
  })
}
