import { describe, expect, it } from 'vitest'
import { describeNexusMcpFailure } from '../electron/main/mcp-error'
import { describeStudioMcpFailure } from '../electron/mcp/studio-client'

describe('NEXUS MCP child launch failure diagnosis', () => {
  it('detects common packaged native SQLite crash', () => {
    expect(describeNexusMcpFailure('McpError: Connection closed',
      'Error: better_sqlite3.node was compiled against a different NODE_MODULE_VERSION'))
      .toMatch(/native SQLite binding failed/)
  })
  it('identifies missing env and bundled module', () => {
    expect(describeNexusMcpFailure('Connection closed',
      'nexus-mcp: NEXUS_KNOWLEDGE_DB and NEXUS_WORKSPACE_ID are required'))
      .toMatch(/environment is missing/)
    expect(describeNexusMcpFailure('Connection closed', 'Cannot find module XYZ'))
      .toMatch(/dependency or built entry is missing/)
  })
  it('does not echo secret-bearing subprocess stderr into UI', () => {
    const error = describeNexusMcpFailure('Connection closed',
      'AUTHORIZATION=Bearer sensitive-credential-value')
    expect(error).not.toContain('sensitive-credential-value')
    expect(error).toMatch(/subprocess closed/)
  })
})

describe('Roblox Studio bridge launch failure diagnosis', () => {
  it('distinguishes missing mcp.bat, Studio missing and local port conflict', () => {
    expect(describeStudioMcpFailure('spawn failed',
      "'C:\\Users\\Jane' is not recognized as an internal or external command")).toContain('mcp.bat')
    expect(describeStudioMcpFailure('MCP error', 'No Roblox Studio instances are connected')).toMatch(/no Studio place/)
    expect(describeStudioMcpFailure('Connection closed', 'EADDRINUSE 127.0.0.1:13469')).toContain('13469')
  })
  it('never echoes arbitrary Studio subprocess stderr', () => {
    expect(describeStudioMcpFailure('Connection closed', 'token=private-value')).not.toContain('private-value')
  })
})
