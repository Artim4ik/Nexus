/**
 * External MCP client setup: registers the NEXUS MCP server with installed
 * coding-agent CLIs through their own documented commands
 * (`claude mcp add/get/remove --scope user`, `codex mcp add/get/remove`),
 * so their config files are edited by their owners and unrelated servers stay untouched.
 */
import { execCapture } from '../agents/types.js'
import type { McpLaunch } from './knowledge-service.js'

export type ExternalClientKind = 'claude-code' | 'codex'

export interface ExternalClientStatus {
  kind: ExternalClientKind
  label: string
  installed: boolean
  version: string | null
  registered: boolean
  detail: string
}

const SERVER_NAME = 'nexus'
const CLIENTS: Record<ExternalClientKind, { label: string; command: string }> = {
  'claude-code': { label: 'Claude Code', command: 'claude' },
  codex: { label: 'Codex CLI', command: 'codex' },
}

/** execCapture uses shell:true on Windows, so every argument must be quoted. */
function q(arg: string): string {
  if (process.platform !== 'win32') return `'${arg.replaceAll("'", `'\\''`)}'`
  return `"${arg.replaceAll('"', '""')}"`
}

const run = (kind: ExternalClientKind, args: string[], timeoutMs = 60_000) =>
  execCapture(CLIENTS[kind].command, args.map(q), { timeoutMs })

export async function clientStatus(kind: ExternalClientKind): Promise<ExternalClientStatus> {
  const { label } = CLIENTS[kind]
  const ver = await run(kind, ['--version'], 20_000)
  if (ver.failed || !ver.stdout.trim()) return { kind, label, installed: false, version: null, registered: false, detail: `${CLIENTS[kind].command} not found on PATH` }
  const get = await run(kind, ['mcp', 'get', SERVER_NAME])
  return {
    kind, label, installed: true,
    version: ver.stdout.trim().split('\n')[0] ?? null,
    registered: !get.failed,
    detail: (get.failed ? get.stderr || get.stdout : get.stdout).trim().slice(0, 2000),
  }
}

export async function registerClient(kind: ExternalClientKind, launch: McpLaunch): Promise<ExternalClientStatus> {
  // re-register = remove then add, so a moved install path is picked up
  await unregisterClient(kind).catch(() => undefined)
  const env = Object.entries(launch.env)
  const args = kind === 'claude-code'
    ? ['mcp', 'add', '--scope', 'user', SERVER_NAME, ...env.flatMap(([k, v]) => ['-e', `${k}=${v}`]), '--', launch.command, ...launch.args]
    : ['mcp', 'add', SERVER_NAME, ...env.flatMap(([k, v]) => ['--env', `${k}=${v}`]), '--', launch.command, ...launch.args]
  const res = await run(kind, args)
  if (res.failed) throw new Error(`${CLIENTS[kind].label}: ${(res.stderr || res.stdout).trim()}`)
  return await clientStatus(kind)
}

export async function unregisterClient(kind: ExternalClientKind): Promise<ExternalClientStatus> {
  const args = kind === 'claude-code' ? ['mcp', 'remove', '--scope', 'user', SERVER_NAME] : ['mcp', 'remove', SERVER_NAME]
  await run(kind, args)
  return await clientStatus(kind)
}

export const EXTERNAL_CLIENTS = Object.keys(CLIENTS) as ExternalClientKind[]
