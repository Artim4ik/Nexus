import { describe, expect, it } from 'vitest'
import { studioMcpWindowsStdioOptions, studioMcpBatPath } from '../electron/mcp/studio-client'

describe('official Roblox Studio MCP Windows launcher', () => {
  it('uses the Studio-provided cmd.exe stdio transport by default', () => {
    const options = studioMcpWindowsStdioOptions()
    expect(options).toEqual({
      command: 'cmd.exe',
      args: ['/c', 'cd /d "%LOCALAPPDATA%\\Roblox" && .\\mcp.bat'],
      stderr: 'pipe',
    })
    expect(options.args).toHaveLength(2)
  })

  it('does not interpolate user input or paths into the cmd.exe command', () => {
    const options = studioMcpWindowsStdioOptions()
    expect(options.args[1]).toContain('"%LOCALAPPDATA%\\Roblox"')
    expect(options.args[1]).toContain('&& .\\mcp.bat')
    expect(options.args[1]).not.toContain('http://')
    expect(options.args[1]).not.toContain('powershell')
    expect(options.args[1]).not.toContain('Rojo')
    expect(options.args[1]).not.toContain('ZCode')
  })

  it('reports the installed bridge location under LOCALAPPDATA', () => {
    const before = process.env['LOCALAPPDATA']
    try {
      process.env['LOCALAPPDATA'] = 'C:\\Users\\Example Person\\AppData\\Local'
      expect(studioMcpBatPath()).toMatch(/Roblox[\\/]mcp\.bat$/)
    } finally {
      if (before === undefined) delete process.env['LOCALAPPDATA']
      else process.env['LOCALAPPDATA'] = before
    }
  })
})
