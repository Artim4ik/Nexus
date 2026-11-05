import { describe, expect, it } from 'vitest'
import { assertStudioReadOnlyTool } from '../electron/mcp/studio-tool-policy'

describe('renderer Studio MCP direct-call policy', () => {
  it('allows Studio discovery and hierarchy reads', () => {
    expect(() => assertStudioReadOnlyTool('list_roblox_studios')).not.toThrow()
    expect(() => assertStudioReadOnlyTool('search_game_tree')).not.toThrow()
    expect(() => assertStudioReadOnlyTool('inspect_instance')).not.toThrow()
  })

  it('allows script and console reading without arbitrary execution', () => {
    expect(() => assertStudioReadOnlyTool('script_read')).not.toThrow()
    expect(() => assertStudioReadOnlyTool('get_console_output')).not.toThrow()
  })

  it('blocks all direct Studio source/property/instance mutation commands', () => {
    for (const name of ['multi_edit', 'replace_script_source', 'set_instance_properties',
      'create_instance', 'delete_instance', 'insert_asset']) {
      expect(() => assertStudioReadOnlyTool(name), name).toThrow(/blocked/)
    }
  })

  it('blocks raw Luau and gameplay input through direct IPC', () => {
    for (const name of ['execute_luau', 'run_luau', 'exec_luau',
      'start_stop_play', 'user_keyboard_input', 'character_navigation']) {
      expect(() => assertStudioReadOnlyTool(name), name).toThrow(/blocked/)
    }
  })

  it('fails closed for unknown tools and malformed names', () => {
    for (const name of ['unknown_tool', '', undefined, null, 1,
      'script_read; execute_luau', { name: 'script_read' }]) {
      expect(() => assertStudioReadOnlyTool(name), String(name)).toThrow(/blocked/)
    }
  })
})
