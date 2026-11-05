/**
 * Codex CLI adapter — official non-interactive mode:
 *   codex exec --json [--sandbox read-only|workspace-write] [-C cwd] <prompt>
 * `--json` emits experimental JSONL events; we parse the documented shapes and
 * pass unknown lines through as text. Auth: `codex login status`.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { killTree, type AgentAdapter, type AgentRunHandle } from './types.js'
import { execCapture, shellQuote } from './types.js'
import type { AgentCapability, AgentDiscoverInfo, AgentEvent, AgentTaskSpec } from '@nexus/shared'

const COMMAND = 'codex'

const q = shellQuote

/** Official Codex CLI non-interactive invocation, including session resume. */
export function buildCodexExecArgs(spec: AgentTaskSpec): string[] {
  const sandbox = spec.sandbox === 'read-only' ? 'read-only' : 'workspace-write'
  const args: string[] = spec.resumeSessionId
    ? ['exec', 'resume', spec.resumeSessionId, '--json', '-C', spec.cwd]
    : ['exec', '--json', '--sandbox', sandbox, '-C', spec.cwd]

  // The resume subcommand does not consistently support --sandbox.
  // Config overrides are supported for resumed sessions.
  for (let i = 0; i < spec.extraArgs.length; i++) {
    const extra = spec.extraArgs[i]!
    if (/^(?:--dangerously-bypass-approvals-and-sandbox|--yolo|--dangerously-bypass-hook-trust|--approve-for-me|--not-so-yolo|--sandbox(?:=|$)|--ask-for-approval(?:=|$))/.test(extra) ||
        extra === '-s') {
      throw new Error('Unsafe Codex CLI option cannot override the NEXUS sandbox policy')
    }
    if (extra === '-c' || extra === '--config') {
      const config = spec.extraArgs[++i]
      if (!config || !config.startsWith('mcp_servers.')) {
        throw new Error('Codex config overrides are restricted to NEXUS MCP server entries')
      }
      args.push(extra, config)
    } else {
      args.push(extra)
    }
  }

  for (const image of spec.images) args.push('--image=' + image)
  if (spec.resumeSessionId) args.push('-c', 'sandbox_mode="' + sandbox + '"')

  // Explicit stdin prompt marker is supported by exec and exec resume.
  args.push('-')
  return args
}

export class CodexAdapter implements AgentAdapter {
  readonly kind = 'codex'

  async discover(): Promise<AgentDiscoverInfo & { installed: boolean }> {
    const versionRes = await execCapture(COMMAND, ['--version'], { timeoutMs: 20_000 })
    const installed = !versionRes.failed && versionRes.stdout.trim().length > 0

    let authenticated: boolean | undefined
    let authHint: string | undefined
    if (installed) {
      const authRes = await execCapture(COMMAND, ['login', 'status'], { timeoutMs: 15_000 })
      authenticated = !authRes.failed
      authHint = authenticated
        ? authRes.stdout.trim().split('\n')[0]
        : 'Not signed in — run `codex login` once; NEXUS never handles credentials.'
    }

    const caps: AgentCapability[] = ['headless-task', 'streaming', 'patches', 'cancel', 'images']
    return {
      kind: 'codex',
      label: 'OpenAI Codex CLI',
      command: COMMAND,
      installed,
      version: installed ? versionRes.stdout.trim().split('\n')[0] : undefined,
      authenticated,
      authHint,
      capabilities: installed ? caps : [],
      notes: installed
        ? ['--json is marked experimental upstream; output parsing degrades gracefully to plain text.']
        : ['codex CLI not found on PATH. Install: npm i -g @openai/codex'],
    }
  }

  async run(
    taskId: string,
    spec: AgentTaskSpec,
    onEvent: (ev: AgentEvent) => void,
  ): Promise<AgentRunHandle> {
    const args = buildCodexExecArgs(spec)
    const cmdLine = [COMMAND, ...args.map(q)].join(' ')
    const child: ChildProcess = spawn(cmdLine, {
      shell: true,
      windowsHide: true,
      cwd: spec.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NEXUS_SUBAGENT: taskId },
    })
    // The prompt goes on stdin (codex exec reads it when no positional prompt is given):
    // prompts may carry task/teammate text, and cmd.exe would expand %VAR% in argv.
    // stdin is ended right away — an open pipe makes codex wait for more input.
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(spec.prompt)

    let killed = false
    let lastAssistant = ''
    const timer = setTimeout(() => {
      killed = true
      killTree(child)
    }, spec.timeoutMs)

    onEvent({ type: 'started', ts: Date.now() })

    let buffered = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      buffered += chunk.toString()
      let idx: number
      while ((idx = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, idx).trim()
        buffered = buffered.slice(idx + 1)
        if (line) this.handleLine(line, onEvent, (t) => (lastAssistant = t))
      }
    })

    child.on('close', async (code) => {
      clearTimeout(timer)
      let diff: string | undefined
      if (!killed && spec.sandbox === 'workspace-write') {
        const gitRes = await execCapture('git', ['diff', 'HEAD'], { timeoutMs: 30_000, cwd: spec.cwd })
        if (!gitRes.failed && gitRes.stdout.trim()) diff = gitRes.stdout
      }
      if (killed) onEvent({ type: 'error', message: 'timeout or cancelled', ts: Date.now() })
      onEvent({
        type: 'finished',
        ok: code === 0 && !killed,
        exitCode: code,
        resultText: lastAssistant || undefined,
        diff,
        ts: Date.now(),
      })
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      onEvent({ type: 'error', message: String(err), ts: Date.now() })
      onEvent({ type: 'finished', ok: false, exitCode: null, ts: Date.now() })
    })

    return {
      taskId,
      cancel: async () => {
        killed = true
        killTree(child)
      },
    }
  }

  private handleLine(
    line: string,
    emit: (ev: AgentEvent) => void,
    captureAssistant: (t: string) => void,
  ): void {
    let obj: unknown
    try {
      obj = JSON.parse(line)
    } catch {
      // Plain-text progress lines from codex exec
      emit({ type: 'stdout', text: line, ts: Date.now() })
      return
    }
    const ev = obj as Record<string, unknown>

    // Newer codex --json shape: {"type":"item.completed","item":{"type":"agent_message","text":...}}
    const type = (ev['type'] as string | undefined) ?? ''
    if (type === 'thread.started') {
      const id = (ev['thread_id'] as string | undefined) ?? (ev['id'] as string | undefined)
      if (id) emit({ type: 'started', sessionId: id, ts: Date.now() })
      return
    }
    const item = ev['item'] as Record<string, unknown> | undefined
    if (item) {
      const itemType = item['type'] as string | undefined
      if (itemType === 'agent_message' || itemType === 'message') {
        const text = (item['text'] ?? item['content']) as string | undefined
        if (text) {
          captureAssistant(text)
          emit({ type: 'assistant', text, ts: Date.now() })
        }
        return
      }
      if (itemType === 'command_execution' || itemType === 'tool_call' || itemType === 'file_change') {
        emit({
          type: 'tool',
          tool: String(item['command'] ?? item['tool'] ?? itemType),
          input: String(item['status'] ?? ''),
          ts: Date.now(),
        })
        return
      }
    }
    // Older shape: {"msg":{"type":"agent_message","message":"..."}}
    const msg = ev['msg'] as Record<string, unknown> | undefined
    if (msg) {
      const text = (msg['message'] ?? msg['text']) as string | undefined
      if (typeof text === 'string' && text) {
        captureAssistant(text)
        emit({ type: 'assistant', text, ts: Date.now() })
        return
      }
    }
    if (type === 'turn.completed' || type === 'item.completed') return
    emit({ type: 'stdout', text: line.slice(0, 4000), ts: Date.now() })
  }
}
