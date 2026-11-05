/**
 * Renderer-facing Studio tool boundary.
 *
 * Direct low-level callTool() was previously an arbitrary MCP invocation.
 * Even a native approval dialog in studio:applyEdit was bypassable by calling
 * 'execute_luau', 'multi_edit', 'set_instance_properties', etc. directly.
 *
 * Allow only explicitly recognized non-mutating discovery/read operations.
 * All Studio mutations must use the safe-edit pipeline and trusted approval.
 */
const STUDIO_READ_ONLY_TOOLS = new Set([
  'list_roblox_studios',
  'get_studio_state',
  'search_game_tree',
  'inspect_instance',
  'get_instance',
  'get_instance_details',
  'read_instance',
  'get_hierarchy',
  'get_data_model',
  'list_children',
  'script_read',
  'get_script_source',
  'read_script',
  'get_instance_source',
  'get_console_output',
  'get_console_logs',
  'read_console_logs',
  'screen_capture',
  'capture_screen',
])

export function assertStudioReadOnlyTool(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !STUDIO_READ_ONLY_TOOLS.has(name)) {
    throw new Error('Direct Studio MCP mutation is blocked. Use the NEXUS safe-edit review flow.')
  }
}
