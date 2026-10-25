/**
 * Claude Code adapter — official headless mode:
 *   claude -p <prompt> --output-format stream-json --verbose
 * Emits JSONL events we translate to AgentEvent. Session resume via --resume.
 * Auth lives in the CLI's own store; we never touch credentials.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { killTree, type AgentAdapter, type AgentRunHandle } from './types.js'
import { execCapture } from './types.js'
import type { AgentCapability, AgentDiscoverInfo, AgentEvent, AgentTaskSpec } from '@nexus/shared'

const COMMAND = 'claude'

/** Quote an argument for a Windows shell:true command line. */
function q(arg: string): string {
  if (process.platform !== 'win32') return `'${arg.replaceAll("'", `'\\''`)}'`
  return `"${arg.replaceAll('"', '""')}"`
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly kind = 'claude-code'

  async discover(): Promise<AgentDiscoverInfo & { installed: boolean }> {
    const versionRes = await execCapture(COMMAND, ['--version'], { timeoutMs: 20_000 })
    const installed = !versionRes.failed && versionRes.stdout.trim().length > 0
    const helpRes = installed
      ? await execCapture(COMMAND, ['--help'], { timeoutMs: 20_000 })
      : { stdout: '', stderr: '' } as const
    const help = helpRes.stdout

    const caps: AgentCapability[] = []
    if (/-p|--print/.test(help)) caps.push('headless-task')
    if (/--output-format/.test(help)) caps.push('streaming')
    if (/--resume/.test(help)) caps.push('sessions')
    if (/--allowedTools|--allowed-tools/.test(help)) caps.push('tools')
    caps.push('patches', 'cancel')
    // image input: positional file arguments (recent builds)
    if (/\[file/.test(help) || /image/i.test(help)) caps.push('images')

    return {
      kind: 'claude-code',
      label: 'Claude Code',
      command: COMMAND,
      installed,
      version: installed ? versionRes.stdout.trim().split('\n')[0] : undefined,
      authenticated: undefined,
      authHint: 'Uses the CLI login on this machine (`claude` interactive once). NEXUS never handles credentials.',
      capabilities: caps,
      notes: installed
        ? []
        : ['claude CLI not found on PATH. Install: https://claude.com/claude-code'],
    }
  }

  async run(
    taskId: string,
    spec: AgentTaskSpec,
    onEvent: (ev: AgentEvent) => void,
  ): Promise<AgentRunHandle> {
    const args: string[] = ['-p']
    // mcp__nexus = NEXUS knowledge tools (attached via --mcp-config in extraArgs); the server itself enforces workspace scope
    if (spec.sandbox === 'read-only') {
      args.push('--allowedTools', 'Read Glob Grep LS WebFetch WebSearch mcp__nexus')
    } else {
      args.push('--allowedTools', 'Read Glob Grep LS WebFetch WebSearch Edit Write MultiEdit NotebookEdit Bash mcp__nexus')
    }
    if (spec.resumeSessionId) args.push('--resume', spec.resumeSessionId)
    if (spec.images.length > 0) args.push('--max-turns', '32')
    args.push('--output-format', 'stream-json', '--verbose')
    for (const extra of spec.extraArgs) args.push(extra)

    // Prompt travels over STDIN, never as a shell argument: Windows cmd.exe
    // mangles multi-line prompts containing quotes (e.g. JSON snippets), and
    // `claude -p` reads stdin when no positional prompt is given. Image file
    // paths stay positional (plain paths survive quoting).
    const positionals = [...spec.images]

    const cmdLine = [COMMAND, ...args.map(q), ...positionals.map(q)].join(' ')
    const child: ChildProcess = spawn(cmdLine, {
      shell: true,
      windowsHide: true,
      cwd: spec.cwd,
      env: { ...process.env, NEXUS_SUBAGENT: taskId },
    })

    // feed the prompt; write errors (EPIPE on early exit) are non-fatal
    child.stdin?.on('error', () => undefined)
    child.stdin?.write(spec.prompt)
    child.stdin?.end()

    let sessionId: string | undefined
    let lastAssistant = ''
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      killTree(child)
    }, spec.timeoutMs)

    const emit = (ev: AgentEvent) => onEvent(ev)
    emit({ type: 'started', ts: Date.now() })

    const lineBuffer: Buffer[] = []
    let buffered = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      buffered += chunk.toString()
      let idx: number
      while ((idx = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, idx).trim()
        buffered = buffered.slice(idx + 1)
        if (line) this.handleLine(line, emit, (sid) => (sessionId = sid), (t) => (lastAssistant = t))
      }
      lineBuffer.length = 0
    })

    let stderrText = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString()
    })

    const done = new Promise<void>((resolve) => {
      child.on('error', (err) => {
        clearTimeout(timer)
        emit({ type: 'error', message: String(err), ts: Date.now() })
        emit({ type: 'finished', ok: false, exitCode: null, ts: Date.now() })
        resolve()
      })
      child.on('close', async (code) => {
        clearTimeout(timer)
        if (killed) {
          emit({ type: 'error', message: 'timeout: agent killed', ts: Date.now() })
          emit({ type: 'finished', ok: false, exitCode: code, ts: Date.now() })
          return resolve()
        }
        // Capture produced patch if the cwd is a git worktree/ repo
        let diff: string | undefined
        if (spec.sandbox === 'workspace-write') {
          const gitRes = await execCapture('git', ['diff', 'HEAD'], { timeoutMs: 30_000, cwd: spec.cwd })
          if (!gitRes.failed && gitRes.stdout.trim()) diff = gitRes.stdout
        }
        emit({
          type: 'finished',
          ok: code === 0,
          exitCode: code,
          resultText: lastAssistant || undefined,
          diff,
          ts: Date.now(),
        })
        resolve()
      })
    })
    void done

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
    setSession: (sid: string) => void,
    captureAssistant: (text: string) => void,
  ): void {
    let obj: unknown
    try {
      obj = JSON.parse(line)
    } catch {
      emit({ type: 'stdout', text: line, ts: Date.now() })
      return
    }
    const ev = obj as Record<string, unknown>
    const type = ev['type'] as string | undefined
    if (type === 'system' && ev['subtype'] === 'init' && typeof ev['session_id'] === 'string') {
      setSession(ev['session_id'])
      emit({ type: 'started', sessionId: ev['session_id'], ts: Date.now() })
      return
    }
    if (type === 'assistant') {
      const message = ev['message'] as { content?: Array<{ type: string; text?: string; name?: string; input?: unknown }> } | undefined
      for (const part of message?.content ?? []) {
        if (part.type === 'text' && part.text) {
          captureAssistant(part.text)
          emit({ type: 'assistant', text: part.text, ts: Date.now() })
        } else if (part.type === 'tool_use') {
          emit({
            type: 'tool',
            tool: part.name ?? 'unknown',
            input: typeof part.input === 'string' ? part.input : JSON.stringify(part.input ?? {}).slice(0, 2000),
            ts: Date.now(),
          })
        }
      }
      return
    }
    if (type === 'result') {
      const result = ev['result']
      if (typeof result === 'string' && result) captureAssistant(result)
      if (ev['subtype'] === 'error_max_turns' || ev['subtype'] === 'error_during_execution') {
        emit({ type: 'error', message: String(ev['error'] ?? ev['subtype']), ts: Date.now() })
      }
      return // final 'finished' is emitted on process close
    }
    // Unknown JSON lines pass through as stdout text
    emit({ type: 'stdout', text: line.slice(0, 4000), ts: Date.now() })
  }
}
