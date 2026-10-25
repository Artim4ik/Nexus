/**
 * Managed Graphify runtime (official `graphifyy` package, Apache-2.0) in an
 * isolated venv owned by NEXUS. Fully local: code graphs are built structurally
 * (`graphify update`, no LLM, no API key). Outputs go to NEXUS-managed storage
 * via GRAPHIFY_OUT, never into the user's source folder.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const GRAPHIFY_VERSION = '0.9.95'

export interface GraphifyInfo { installed: boolean; version: string | null; python: string; mcp: boolean; error?: string }

export interface GraphifyBuild {
  ok: boolean
  durationMs: number
  nodes: number
  edges: number
  /** "had syntax errors and may be partially extracted" etc., verbatim from Graphify */
  warnings: string[]
  error?: string
}

/** Live Graphify processes, so app shutdown can terminate them instead of leaking. */
const active = new Set<ChildProcess>()
export function killGraphifyProcesses(): void {
  for (const c of active) c.kill()
  active.clear()
}

function run(cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number; onLine?: (l: string) => void } = {}): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...opts.env }, windowsHide: true })
    active.add(child)
    child.on('exit', () => active.delete(child))
    let out = ''
    const onData = (d: Buffer) => {
      const s = d.toString()
      out += s
      for (const l of s.split(/\r?\n/)) if (l.trim()) opts.onLine?.(l)
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    const t = setTimeout(() => child.kill(), opts.timeoutMs ?? 600_000)
    child.on('error', (e) => { clearTimeout(t); resolve({ code: null, out: out + String(e) }) })
    child.on('close', (code) => { clearTimeout(t); resolve({ code, out }) })
  })
}

export class GraphifyRuntime {
  constructor(readonly venvDir: string) {}

  get python(): string {
    return process.platform === 'win32' ? join(this.venvDir, 'Scripts', 'python.exe') : join(this.venvDir, 'bin', 'python')
  }

  async detect(): Promise<GraphifyInfo> {
    if (!existsSync(this.python)) return { installed: false, version: null, python: this.python, mcp: false }
    const r = await run(this.python, ['-I', '-c', 'import importlib.metadata as m, importlib.util as u; print(m.version("graphifyy")); print(bool(u.find_spec("mcp")))'], { timeoutMs: 60_000 })
    if (r.code !== 0) return { installed: false, version: null, python: this.python, mcp: false, error: r.out.trim().slice(-500) }
    const [version, mcp] = r.out.trim().split(/\r?\n/)
    return { installed: true, version: version ?? null, python: this.python, mcp: mcp === 'True' }
  }

  /** Create the venv with a system Python 3.10+ and install the pinned package (+ MCP extra). */
  async install(onLine: (l: string) => void = () => {}): Promise<GraphifyInfo> {
    if (!existsSync(this.python)) {
      const candidates: [string, string[]][] = process.platform === 'win32'
        ? [['py', ['-3.12']], ['py', ['-3.11']], ['py', ['-3.10']], ['py', ['-3']], ['python', []]]
        : [['python3', []]]
      let made = false
      for (const [cmd, pre] of candidates) {
        const r = await run(cmd, [...pre, '-m', 'venv', this.venvDir], { onLine, timeoutMs: 180_000 })
        if (r.code === 0 && existsSync(this.python)) { made = true; break }
      }
      if (!made) throw new Error('No usable Python 3.10+ found. Install Python from python.org (tick "Add to PATH"), then retry.')
    }
    const r = await run(this.python, ['-I', '-m', 'pip', 'install', '--disable-pip-version-check', `graphifyy[mcp]==${GRAPHIFY_VERSION}`], { onLine, timeoutMs: 900_000 })
    if (r.code !== 0) throw new Error(`pip install failed:\n${r.out.slice(-2000)}`)
    return await this.detect()
  }

  /** Structural (AST) build/refresh of one folder's graph; incremental via Graphify's own cache in outDir. */
  async update(root: string, outDir: string, opts: { force?: boolean } = {}): Promise<GraphifyBuild> {
    const t0 = Date.now()
    // -I + cwd outside the user's folder: `python -m` puts the cwd first on sys.path, so a connected
    // repo containing e.g. json.py or graphify/ would otherwise run as code
    const args = ['-I', '-m', 'graphify', 'update', root]
    if (opts.force) args.push('--force')
    mkdirSync(outDir, { recursive: true })
    const r = await run(this.python, args, { cwd: outDir, env: { GRAPHIFY_OUT: outDir } })
    const warnings = r.out.split(/\r?\n/).filter((l) => /warning/i.test(l)).map((l) => l.trim())
    const graph = readGraph(outDir)
    if (r.code !== 0 || !graph) {
      return { ok: false, durationMs: Date.now() - t0, nodes: graph?.nodes.length ?? 0, edges: graph?.links.length ?? 0, warnings, error: r.out.trim().slice(-1500) || `exit ${r.code}` }
    }
    return { ok: true, durationMs: Date.now() - t0, nodes: graph.nodes.length, edges: graph.links.length, warnings }
  }

  /** Graphify's own MCP server over stdio for one graph. */
  mcpLaunch(graphPath: string): { command: string; args: string[]; env: Record<string, string> } {
    return { command: this.python, args: ['-I', '-m', 'graphify.serve', graphPath], env: { PYTHONIOENCODING: 'utf-8' } }
  }
}

export interface GraphifyNode {
  id: string
  label: string
  file_type?: string
  source_file?: string
  source_location?: string
  community?: number
  _origin?: string
}
export interface GraphifyLink {
  source: string
  target: string
  relation: string
  confidence: 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS'
  confidence_score?: number
  source_file?: string
  source_location?: string
}
export interface GraphifyGraph { nodes: GraphifyNode[]; links: GraphifyLink[]; built_at_commit?: string | null }

/** Parse a graph file (default Graphify's graph.json); null if missing or corrupt — callers mark the graph unavailable. */
export function readGraph(outDir: string, file = 'graph.json'): GraphifyGraph | null {
  try {
    const g = JSON.parse(readFileSync(join(outDir, file), 'utf8')) as GraphifyGraph
    return Array.isArray(g.nodes) && Array.isArray(g.links) ? g : null
  } catch {
    return null
  }
}
