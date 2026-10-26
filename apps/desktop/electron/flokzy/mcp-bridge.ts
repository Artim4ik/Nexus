/**
 * MCP Bridge for Flokzy.
 *
 * Resolves launch configuration for the Flokzy stdio MCP server,
 * enabling AI subagents (Claude Code, Codex, Orchestrator) to talk to Flokzy.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveFlokzyConfig, type ResolveConfigOptions } from './client.js'

export interface McpLaunch {
  command: string
  args: string[]
  env: Record<string, string>
}

export interface ResolveFlokzyMcpOptions extends ResolveConfigOptions {
  homeDir?: string
  scriptPath?: string
  distPath?: string
  nodeBinary?: string
}

/**
 * Resolves the launch command, arguments, and environment variables for the
 * local Flokzy MCP server.
 *
 * Priority:
 * 1. Checks if `$HOME/.flokzy/flokzy-mcp` exists (standard stdio wrapper script).
 * 2. Checks if `$HOME/.flokzy/mcp-server/dist/index.js` exists (direct Node entrypoint).
 *
 * Returns `null` if Flokzy is not configured (missing API key) or if neither
 * launcher can be found.
 */
export function resolveFlokzyMcpLaunch(options: ResolveFlokzyMcpOptions = {}): McpLaunch | null {
  const config = options.override ? resolveFlokzyConfig(options) : resolveFlokzyConfig(options)

  if (!config.apiKey) {
    return null
  }

  const home = options.homeDir ?? homedir()
  const scriptPath = options.scriptPath ?? join(home, '.flokzy', 'flokzy-mcp')
  const distPath = options.distPath ?? join(home, '.flokzy', 'mcp-server', 'dist', 'index.js')

  const env: Record<string, string> = {
    FLOKZY_API_KEY: config.apiKey,
    FLOKZY_BASE_URL: config.baseUrl,
    FLOKZY_WEB_URL: config.webUrl,
  }

  // Check for custom command in environment
  const customCmd = options.env?.FLOKZY_MCP_COMMAND ?? process.env.FLOKZY_MCP_COMMAND
  if (customCmd && existsSync(customCmd)) {
    return {
      command: customCmd,
      args: [],
      env,
    }
  }

  // 1. Check for ~/.flokzy/flokzy-mcp executable script
  if (existsSync(scriptPath)) {
    return {
      command: scriptPath,
      args: [],
      env,
    }
  }

  // 2. Check for ~/.flokzy/mcp-server/dist/index.js node bundle
  if (existsSync(distPath)) {
    let nodeBin = options.nodeBinary
    if (!nodeBin) {
      if (existsSync('/opt/homebrew/bin/node')) {
        nodeBin = '/opt/homebrew/bin/node'
      } else if (existsSync('/usr/local/bin/node')) {
        nodeBin = '/usr/local/bin/node'
      } else if (!process.execPath.toLowerCase().includes('electron')) {
        nodeBin = process.execPath
      } else {
        nodeBin = 'node'
      }
    }
    return {
      command: nodeBin,
      args: [distPath],
      env,
    }
  }

  return null
}
