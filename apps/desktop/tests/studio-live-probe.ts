/**
 * Live probe for the real Roblox Studio MCP server.
 *
 * Run directly (no vitest):  npx tsx tests/studio-live-probe.ts   (or pnpm probe:studio)
 *
 * Attempts a real connection to Studio's built-in MCP endpoint. If Studio is
 * not running (or MCP is disabled), exits politely with code 0 and an honest
 * "NOT AVAILABLE" verdict — success is NEVER simulated.
 */
import { StudioMcpClient, DEFAULT_STUDIO_MCP_URL } from '../electron/mcp/studio-client.js'

async function main(): Promise<void> {
  const url = process.env['NEXUS_STUDIO_MCP_URL'] ?? DEFAULT_STUDIO_MCP_URL
  const studio = new StudioMcpClient()

  console.log(`[studio-probe] attempting real connection to ${url} ...`)
  try {
    const conn = await studio.connect(url)
    if (conn.tools.length === 0) {
      console.error('[studio-probe] connected, but the server exposed no tools — treating as NOT AVAILABLE')
      console.log('STUDIO-LIVE: NOT AVAILABLE — live session not verified (empty tool list)')
      return
    }
    console.log(`[studio-probe] CONNECTED. serverName=${conn.serverName ?? 'unknown'}`)
    console.log(`[studio-probe] tools (${conn.tools.length}):`)
    for (const t of conn.tools) console.log(`  - ${t}`)
    try {
      const hierarchy = await studio.getHierarchy()
      const text = JSON.stringify(hierarchy)
      console.log(`[studio-probe] getHierarchy → ${text.slice(0, 500)}${text.length > 500 ? '…' : ''}`)
    } catch (e) {
      console.log(`[studio-probe] getHierarchy failed (tool naming drift?): ${String(e).slice(0, 200)}`)
    }
    console.log('STUDIO-LIVE: VERIFIED')
  } catch (e) {
    console.error('[studio-probe] connection failed:', String(e).split('\n')[0])
    console.error('[studio-probe] To enable: open Roblox Studio → File → Preferences → Studio → Extensions → enable MCP Server, then re-run `pnpm probe:studio`.')
    console.log('STUDIO-LIVE: NOT AVAILABLE — live session not verified')
  } finally {
    await studio.disconnect().catch(() => undefined)
  }
}

void main()
