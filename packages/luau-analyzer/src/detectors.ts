/**
 * Detection passes for the Luau analyzer.
 *
 * All detection is line-oriented over comment-stripped code and gated by the
 * string mask from strip.ts: comments are already blanked to spaces, and any
 * regex match that starts inside a string literal (mask != none) is skipped,
 * so strings/comments can never produce nodes or edges.
 *
 * Analysis runs in two phases per project (orchestrated by index.ts):
 *  1. a declaration pass per file (bindings, requires, Instance.new creations,
 *     GetDataStore, GetService, PlayerGui touches) which also fills global
 *     symbol sets;
 *  2. a usage pass per file (remote fires/listens/invokes/handles, DataStore
 *     reads/writes, analytics tracking) that can resolve names globally.
 */
import type { CodeEdgeKind, CodeNode } from '@nexus/shared'
import type { SourceFile } from './index.js'
import { fileDisplayName, fileIdFor, normalizeInstancePath } from './graph.js'
import { inString, stripComments, type StrippedSource } from './strip.js'

/** Common Roblox services recognized for `game.X` / bare-identifier access. */
export const SERVICE_NAMES = [
  'Players',
  'ReplicatedStorage',
  'ServerScriptService',
  'ServerStorage',
  'StarterGui',
  'StarterPlayer',
  'RunService',
  'TweenService',
  'HttpService',
  'DataStoreService',
  'MarketplaceService',
  'PhysicsService',
  'SoundService',
  'Lighting',
  'TeleportService',
  'UserInputService',
  'ContextActionService',
  'CollectionService',
] as const

const SERVICE_SET: ReadonlySet<string> = new Set<string>(SERVICE_NAMES)

const REMOTE_CLASSES: ReadonlySet<string> = new Set(['RemoteEvent', 'RemoteFunction'])

const UI_CLASSES: ReadonlySet<string> = new Set([
  'ScreenGui',
  'Frame',
  'ScrollingFrame',
  'TextLabel',
  'TextButton',
  'TextBox',
  'ImageLabel',
  'ImageButton',
  'CanvasGroup',
  'BillboardGui',
  'SurfaceGui',
  'UIListLayout',
  'UIGridLayout',
  'UIPadding',
  'UICorner',
  'UIStroke',
])

const IDENT_RE = /^[A-Za-z_]\w*$/
const DATASTORE_NAME_RE = /^[A-Za-z0-9_.\-]+$/

export type FileBaseKind = 'module' | 'script' | 'localscript'

/** Per-file analysis context shared by the declaration and usage passes. */
export interface FileScan {
  readonly file: SourceFile
  readonly fileId: string
  readonly stripped: StrippedSource
  readonly lines: string[]
  readonly lineStarts: number[]
  /** Instance path split into segments ([] when the file has no instancePath). */
  readonly instanceParts: readonly string[]
  readonly displayName: string
  readonly baseKind: FileBaseKind
  /** local variable -> remote name (WaitForChild/FindFirstChild/dot-index/Instance.new bindings). */
  readonly remoteBindings: Map<string, string>
  /** local variable -> datastore name. */
  readonly datastoreBindings: Map<string, string>
  /** local variable -> service name. */
  readonly serviceBindings: Map<string, string>
  createsUI: boolean
  touchesPlayerGui: boolean
  /** File ids this file requires (outgoing), used by the gameplay_system heuristic. */
  readonly requiredFileIds: Set<string>
}

export interface ProjectIndex {
  readonly scans: readonly FileScan[]
  /** normalized instancePath -> scan (first file wins on duplicates). */
  readonly fileByInstancePath: ReadonlyMap<string, FileScan>
}

/** Symbol names discovered project-wide by the declaration pass. */
export interface GlobalSymbols {
  readonly remoteEvents: Set<string>
  readonly remoteFunctions: Set<string>
  readonly datastores: Set<string>
}

export function createGlobalSymbols(): GlobalSymbols {
  return { remoteEvents: new Set(), remoteFunctions: new Set(), datastores: new Set() }
}

/** Destination for detector findings; line numbers are 1-based. */
export interface ScanSink {
  addNode(node: CodeNode): void
  addEdge(from: string, to: string, kind: CodeEdgeKind, line: number): void
  addWarning(message: string, line: number): void
}

// ---------------------------------------------------------------------------
// Regexes (module-level, /g; always gated by the string mask at match start)
// ---------------------------------------------------------------------------

const RE_GETSERVICE_BOUND =
  /local\s+([A-Za-z_]\w*)\s*=\s*game\s*:\s*GetService\s*\(\s*(["'])([A-Za-z_]\w*)\2/g
const RE_GETSERVICE_ANY = /game\s*:\s*GetService\s*\(\s*(["'])([A-Za-z_]\w*)\1/g
const RE_LOCAL_GAME_DOT = /local\s+([A-Za-z_]\w*)\s*=\s*game\s*\.\s*([A-Za-z_]\w*)/g
const RE_GAME_DOT = /\bgame\s*\.\s*([A-Za-z_]\w*)/g

const RE_CHILD_BIND =
  /local\s+([A-Za-z_]\w*)\s*=\s*.*?\b(?:WaitForChild|FindFirstChild)\s*\(\s*(["'])([^"'\n]+)\2/g
const RE_DATASTORE_BIND =
  /local\s+([A-Za-z_]\w*)\s*=\s*.*?:GetDataStore\s*\(\s*(["'])([^"'\n]+)\2/g
const RE_DATASTORE_ANY = /:GetDataStore\s*\(\s*(["'])([^"'\n]+)\1/g

const RE_INSTANCE_NEW_BOUND =
  /local\s+([A-Za-z_]\w*)\s*=\s*Instance\s*\.\s*new\s*\(\s*(["'])([A-Za-z_]\w*)\2/g
const RE_INSTANCE_NEW_ANY = new RegExp(
  `Instance\\s*\\.\\s*new\\s*\\(\\s*(["'])(${[...REMOTE_CLASSES, ...UI_CLASSES].join('|')})\\1`,
  'g',
)

const RE_PLAYERGUI_WORD = /\bPlayerGui\b/g
const RE_PLAYERGUI_QUOTED = /(["'])PlayerGui\1/g

const RE_REQUIRE = /\brequire\s*\(/g

const REMOTE_METHODS =
  'FireServer|FireAllClients|FireClient|OnServerEvent|OnClientEvent|InvokeServer|InvokeClient|OnServerInvoke|OnClientInvoke'
const RE_REMOTE_METHOD = new RegExp(`\\b([A-Za-z_][\\w.]*)\\s*:\\s*(${REMOTE_METHODS})\\s*\\(`, 'g')
const RE_REMOTE_CHAIN = new RegExp(
  `\\b(?:WaitForChild|FindFirstChild)\\s*\\(\\s*(["'])([^"'\\n]+)\\1\\s*\\)\\s*:\\s*(${REMOTE_METHODS})\\s*\\(`,
  'g',
)
const RE_EVENT_CONNECT = /\b([A-Za-z_][\w.]*)\s*\.\s*(OnServerEvent|OnClientEvent)\s*:\s*Connect\s*\(/g
const RE_INVOKE_ASSIGN = /\b([A-Za-z_][\w.]*)\s*\.\s*(OnServerInvoke|OnClientInvoke)\s*=(?!=)/g

const RE_DATASTORE_METHOD =
  /\b([A-Za-z_]\w*)\s*:\s*(GetAsync|SetAsync|UpdateAsync|IncrementAsync|RemoveAsync)\s*\(/g

const RE_ANALYTICS_LOG =
  /\b([A-Za-z_]\w*)\s*:\s*(LogCustomEvent|LogEconomyEvent)\s*\(\s*(["'])([^"'\n]*)\3/g
const RE_ANALYTICS_INLINE =
  /game\s*:\s*GetService\s*\(\s*(["'])AnalyticsService\1\s*\)\s*:\s*(LogCustomEvent|LogEconomyEvent)\s*\(\s*(["'])([^"'\n]*)\3/g
const RE_TELEMETRY_TRACK =
  /\b([A-Za-z_]\w*)\s*[.:]\s*[Tt]rack\s*\(\s*(["'])([^"'\n]*)\2/g

const REMOTE_METHOD_EDGE: Readonly<Record<string, CodeEdgeKind>> = {
  FireServer: 'fires',
  FireAllClients: 'fires',
  FireClient: 'fires',
  OnServerEvent: 'listens',
  OnClientEvent: 'listens',
  InvokeServer: 'invokes',
  InvokeClient: 'invokes',
  OnServerInvoke: 'handles',
  OnClientInvoke: 'handles',
}

/** Methods that imply a RemoteFunction rather than a RemoteEvent. */
const FUNCTION_METHODS: ReadonlySet<string> = new Set([
  'InvokeServer',
  'InvokeClient',
  'OnServerInvoke',
  'OnClientInvoke',
])

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function g(m: RegExpExecArray, index: number): string {
  return m[index] ?? ''
}

function eachMatch(line: string, re: RegExp, cb: (m: RegExpExecArray) => void): void {
  re.lastIndex = 0
  let m = re.exec(line)
  while (m !== null) {
    cb(m)
    if (re.lastIndex === m.index) re.lastIndex++ // zero-length safety
    m = re.exec(line)
  }
  re.lastIndex = 0
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Extra gate for "bridging" regexes (`local X = <expr>:Method(...)`): verify the
 * method token itself is code, not string content bridged over by `.*?`.
 */
function tokenInCode(scan: FileScan, lineIndex: number, m: RegExpExecArray, token: string): boolean {
  const rel = m[0].indexOf(token)
  if (rel < 0) return true
  return !inString(scan.stripped, (scan.lineStarts[lineIndex] ?? 0) + m.index + rel)
}

// ---------------------------------------------------------------------------
// Project index / per-file scan
// ---------------------------------------------------------------------------

/** Resolve the base kind of a file node from SourceFile.kind or the file extension. */
export function resolveBaseKind(file: SourceFile): FileBaseKind {
  if (file.kind !== undefined) return file.kind
  const p = file.filePath.toLowerCase()
  if (p.endsWith('.client.luau') || p.endsWith('.client.lua')) return 'localscript'
  if (p.endsWith('.server.luau') || p.endsWith('.server.lua')) return 'script'
  return 'module'
}

function buildScan(file: SourceFile): FileScan {
  const stripped = stripComments(file.source)
  const lines = stripped.code.split('\n')
  const lineStarts: number[] = []
  let offset = 0
  for (const line of lines) {
    lineStarts.push(offset)
    offset += line.length + 1
  }
  const instanceParts =
    file.instancePath !== undefined && file.instancePath !== ''
      ? normalizeInstancePath(file.instancePath).split('/').filter((p) => p !== '')
      : []
  return {
    file,
    fileId: fileIdFor(file.filePath),
    stripped,
    lines,
    lineStarts,
    instanceParts,
    displayName: fileDisplayName(file),
    baseKind: resolveBaseKind(file),
    remoteBindings: new Map(),
    datastoreBindings: new Map(),
    serviceBindings: new Map(),
    createsUI: false,
    touchesPlayerGui: false,
    requiredFileIds: new Set(),
  }
}

export function buildProjectIndex(files: readonly SourceFile[]): ProjectIndex {
  const scans = files.map(buildScan)
  const fileByInstancePath = new Map<string, FileScan>()
  for (const scan of scans) {
    if (scan.file.instancePath === undefined || scan.file.instancePath === '') continue
    const key = normalizeInstancePath(scan.file.instancePath)
    if (!fileByInstancePath.has(key)) fileByInstancePath.set(key, scan)
  }
  return { scans, fileByInstancePath }
}

// ---------------------------------------------------------------------------
// Declaration pass
// ---------------------------------------------------------------------------

export function runDeclarationPass(
  scan: FileScan,
  index: ProjectIndex,
  globals: GlobalSymbols,
  sink: ScanSink,
): void {
  for (let li = 0; li < scan.lines.length; li++) {
    const line = scan.lines[li]
    if (line === undefined) continue
    const lineStart = scan.lineStarts[li] ?? 0
    const inCode = (col: number): boolean => !inString(scan.stripped, lineStart + col)

    // Services: game:GetService("X") (bound and inline), game.X
    eachMatch(line, RE_GETSERVICE_BOUND, (m) => {
      if (!inCode(m.index)) return
      scan.serviceBindings.set(g(m, 1), g(m, 3))
      addServiceUse(scan, sink, g(m, 3), li)
    })
    eachMatch(line, RE_GETSERVICE_ANY, (m) => {
      if (!inCode(m.index)) return
      addServiceUse(scan, sink, g(m, 2), li)
    })
    eachMatch(line, RE_LOCAL_GAME_DOT, (m) => {
      if (!inCode(m.index)) return
      const svc = g(m, 2)
      if (SERVICE_SET.has(svc)) scan.serviceBindings.set(g(m, 1), svc)
    })
    eachMatch(line, RE_GAME_DOT, (m) => {
      if (!inCode(m.index)) return
      const svc = g(m, 1)
      if (SERVICE_SET.has(svc)) addServiceUse(scan, sink, svc, li)
    })

    // Simple local bindings to remote children: local X = parent:WaitForChild("N") / FindFirstChild
    eachMatch(line, RE_CHILD_BIND, (m) => {
      if (!inCode(m.index)) return
      const method = m[0].includes('WaitForChild') ? 'WaitForChild' : 'FindFirstChild'
      if (!tokenInCode(scan, li, m, method)) return
      scan.remoteBindings.set(g(m, 1), g(m, 3))
    })

    // DataStores: local store = DataStoreService:GetDataStore("N") (+ unbound form)
    eachMatch(line, RE_DATASTORE_BIND, (m) => {
      if (!inCode(m.index)) return
      if (!tokenInCode(scan, li, m, ':GetDataStore')) return
      const name = g(m, 3)
      if (!DATASTORE_NAME_RE.test(name)) return
      scan.datastoreBindings.set(g(m, 1), name)
      addDatastoreNode(globals, sink, name)
    })
    eachMatch(line, RE_DATASTORE_ANY, (m) => {
      if (!inCode(m.index)) return
      const name = g(m, 2)
      if (DATASTORE_NAME_RE.test(name)) addDatastoreNode(globals, sink, name)
    })

    // Instance.new creations (remotes and UI classes)
    const boundRanges: Array<readonly [number, number]> = []
    eachMatch(line, RE_INSTANCE_NEW_BOUND, (m) => {
      if (!inCode(m.index)) return
      boundRanges.push([m.index, m.index + m[0].length])
      handleInstanceCreation(scan, sink, globals, li, g(m, 1), g(m, 3))
    })
    eachMatch(line, RE_INSTANCE_NEW_ANY, (m) => {
      if (!inCode(m.index)) return
      if (boundRanges.some(([s, e]) => m.index >= s && m.index < e)) return
      handleInstanceCreation(scan, sink, globals, li, null, g(m, 2))
    })

    // PlayerGui touches (code word or quoted string argument)
    eachMatch(line, RE_PLAYERGUI_WORD, (m) => {
      if (inCode(m.index)) scan.touchesPlayerGui = true
    })
    eachMatch(line, RE_PLAYERGUI_QUOTED, (m) => {
      if (inString(scan.stripped, lineStart + m.index)) scan.touchesPlayerGui = true
    })
  }

  detectRequires(scan, index, sink)
}

function addServiceUse(scan: FileScan, sink: ScanSink, serviceName: string, line: number): void {
  if (serviceName === '') return
  const id = `service:${serviceName}`
  sink.addNode({ id, kind: 'service', name: serviceName })
  sink.addEdge(scan.fileId, id, 'uses_service', line + 1)
}

function addDatastoreNode(globals: GlobalSymbols, sink: ScanSink, name: string): void {
  const id = `datastore:${name}`
  if (globals.datastores.has(name)) return
  globals.datastores.add(name)
  sink.addNode({ id, kind: 'datastore', name, meta: { name } })
}

/**
 * Handle `local X = Instance.new("Class")` (or unbound `Instance.new("Class")`).
 * Remote names come from a nearby `X.Name = "..."` assignment when present,
 * otherwise the variable name is used and a warning is emitted.
 */
function handleInstanceCreation(
  scan: FileScan,
  sink: ScanSink,
  globals: GlobalSymbols,
  lineIndex: number,
  varName: string | null,
  cls: string,
): void {
  if (REMOTE_CLASSES.has(cls)) {
    const isFunction = cls === 'RemoteFunction'
    const named = findNameAssignment(scan, lineIndex, varName)
    let name = named
    if (name === null) {
      if (varName === null) {
        sink.addWarning(
          `anonymous ${cls} creation (no local binding or .Name assignment)`,
          lineIndex + 1,
        )
        return
      }
      name = varName
      sink.addWarning(`${cls} name inferred from variable '${varName}'`, lineIndex + 1)
    }
    const id = `${isFunction ? 'remotefn' : 'remote'}:${name}`
    if (isFunction) globals.remoteFunctions.add(name)
    else globals.remoteEvents.add(name)
    sink.addNode({
      id,
      kind: isFunction ? 'remote_function' : 'remote_event',
      name,
      meta: { name },
    })
    sink.addEdge(scan.fileId, id, 'creates', lineIndex + 1)
    if (varName !== null) scan.remoteBindings.set(varName, name)
    return
  }
  if (UI_CLASSES.has(cls)) {
    scan.createsUI = true
    const name = findNameAssignment(scan, lineIndex, varName) ?? varName
    if (name === null) return
    const id = `ui:${name}`
    sink.addNode({ id, kind: 'file', name, meta: { uiClass: cls } })
    sink.addEdge(scan.fileId, id, 'creates', lineIndex + 1)
  }
}

/** Search the creation line and the next 8 lines for `var.Name = "Literal"`. */
function findNameAssignment(scan: FileScan, lineIndex: number, varName: string | null): string | null {
  if (varName === null) return null
  const re = new RegExp(
    `(?:^|[^\\w.])${escapeRegExp(varName)}\\s*\\.\\s*Name\\s*=\\s*(["'])([^"'\\n]+)\\1`,
  )
  const end = Math.min(lineIndex + 8, scan.lines.length - 1)
  for (let x = lineIndex; x <= end; x++) {
    const line = scan.lines[x]
    if (line === undefined) continue
    const m = re.exec(line)
    if (m !== null && !inString(scan.stripped, (scan.lineStarts[x] ?? 0) + m.index)) {
      return m[2] ?? null
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Requires
// ---------------------------------------------------------------------------

function detectRequires(scan: FileScan, index: ProjectIndex, sink: ScanSink): void {
  for (let li = 0; li < scan.lines.length; li++) {
    const line = scan.lines[li]
    if (line === undefined) continue
    const lineStart = scan.lineStarts[li] ?? 0
    RE_REQUIRE.lastIndex = 0
    let m = RE_REQUIRE.exec(line)
    while (m !== null) {
      if (inString(scan.stripped, lineStart + m.index)) {
        m = RE_REQUIRE.exec(line)
        continue
      }
      const openCol = m.index + m[0].length - 1
      const closeCol = findCloseParen(line, openCol, (col) => inString(scan.stripped, lineStart + col))
      if (closeCol < 0) break
      const arg = line.slice(openCol + 1, closeCol).trim()
      if (arg !== '') resolveRequire(scan, index, sink, arg, li)
      RE_REQUIRE.lastIndex = closeCol + 1
      m = RE_REQUIRE.exec(line)
    }
  }
}

/** Index of the `)` matching the `(` at `openCol`, skipping masked (string) characters; -1 when unbalanced. */
function findCloseParen(line: string, openCol: number, isMasked: (col: number) => boolean): number {
  let depth = 0
  for (let c = openCol; c < line.length; c++) {
    if (isMasked(c)) continue
    const ch = line.charAt(c)
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return c
    }
  }
  return -1
}

function resolveRequire(
  scan: FileScan,
  index: ProjectIndex,
  sink: ScanSink,
  arg: string,
  lineIndex: number,
): void {
  const warn = (message: string): void => sink.addWarning(message, lineIndex + 1)

  if (/^\d+$/.test(arg)) {
    warn(`numeric require not resolvable: ${arg}`)
    return
  }

  let parts: readonly string[] | null = null
  if (arg === 'script' || arg.startsWith('script.')) {
    if (scan.instanceParts.length === 0) {
      warn(`dynamic require not resolvable: ${arg} (requiring file has no instancePath)`)
      return
    }
    parts = resolveScriptPath(scan.instanceParts, arg)
    if (parts === null) {
      warn(`dynamic require not resolvable: ${arg}`)
      return
    }
  } else {
    parts = resolveServicePath(arg)
    if (parts === null) {
      warn(`dynamic require not resolvable: ${arg}`)
      return
    }
  }

  const targetPath = parts.join('/')
  const target = index.fileByInstancePath.get(targetPath)
  if (target === undefined) {
    warn(`require target not found: ${targetPath}`)
    return
  }
  scan.requiredFileIds.add(target.fileId)
  sink.addEdge(scan.fileId, target.fileId, 'requires', lineIndex + 1)
}

/** Resolve `script[.Parent]*.A.B` against the file's own instance path segments. */
function resolveScriptPath(baseParts: readonly string[], arg: string): string[] | null {
  const parts = [...baseParts]
  const tokens = arg.split('.')
  for (let t = 1; t < tokens.length; t++) {
    const token = tokens[t]
    if (token === undefined) return null
    if (token === 'Parent') {
      if (parts.length === 0) return null
      parts.pop()
    } else if (IDENT_RE.test(token)) {
      parts.push(token)
    } else {
      return null
    }
  }
  return parts
}

/** Resolve `game:GetService("S").A.B`, `game.S.A.B` or bare `S.A.B` (S in the service list). */
function resolveServicePath(arg: string): string[] | null {
  const getService = /^game\s*:\s*GetService\s*\(\s*(["'])([A-Za-z_]\w*)\1\s*\)(.*)$/.exec(arg)
  if (getService !== null) {
    const rest = (getService[3] ?? '').trim()
    if (rest === '') return [getService[2] ?? '']
    if (!rest.startsWith('.')) return null
    const segs = rest.replace(/\s+/g, '').slice(1).split('.')
    if (segs.some((s) => !IDENT_RE.test(s))) return null
    return [getService[2] ?? '', ...segs]
  }
  const compact = arg.replace(/\s+/g, '')
  if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(compact)) return null
  const segs = compact.split('.')
  const head = segs[0] ?? ''
  if (head === 'game') {
    if (segs.length < 2) return null
    return SERVICE_SET.has(segs[1] ?? '') ? segs.slice(1) : null
  }
  return SERVICE_SET.has(head) ? segs : null
}

// ---------------------------------------------------------------------------
// Usage pass
// ---------------------------------------------------------------------------

export function runUsagePass(scan: FileScan, globals: GlobalSymbols, sink: ScanSink): void {
  for (let li = 0; li < scan.lines.length; li++) {
    const line = scan.lines[li]
    if (line === undefined) continue
    const lineStart = scan.lineStarts[li] ?? 0
    const inCode = (col: number): boolean => !inString(scan.stripped, lineStart + col)

    // Remote usage: X:FireServer(...) / X.Y:FireServer(...)
    eachMatch(line, RE_REMOTE_METHOD, (m) => {
      if (!inCode(m.index)) return
      const method = g(m, 2)
      const target = resolveRemoteTarget(scan, globals, g(m, 1), method)
      if (target === null) return
      const kind = REMOTE_METHOD_EDGE[method]
      if (kind === undefined) return
      sink.addNode(target.node)
      sink.addEdge(scan.fileId, target.id, kind, li + 1)
    })

    // Remote usage, chained form: parent:WaitForChild("N"):FireServer(...)
    eachMatch(line, RE_REMOTE_CHAIN, (m) => {
      if (!inCode(m.index)) return
      const method = g(m, 3)
      const target = resolveRemoteTarget(scan, globals, g(m, 2), method, true)
      if (target === null) return
      const kind = REMOTE_METHOD_EDGE[method]
      if (kind === undefined) return
      sink.addNode(target.node)
      sink.addEdge(scan.fileId, target.id, kind, li + 1)
    })

    // Remote listen, property form: X.OnServerEvent:Connect(fn)
    eachMatch(line, RE_EVENT_CONNECT, (m) => {
      if (!inCode(m.index)) return
      const target = resolveRemoteTarget(scan, globals, g(m, 1), 'OnServerEvent')
      if (target === null) return
      sink.addNode(target.node)
      sink.addEdge(scan.fileId, target.id, 'listens', li + 1)
    })

    // Remote handler, property form: X.OnServerInvoke = fn
    eachMatch(line, RE_INVOKE_ASSIGN, (m) => {
      if (!inCode(m.index)) return
      const target = resolveRemoteTarget(scan, globals, g(m, 1), 'OnServerInvoke')
      if (target === null) return
      sink.addNode(target.node)
      sink.addEdge(scan.fileId, target.id, 'handles', li + 1)
    })

    // DataStore access on bound or name-matching variables
    eachMatch(line, RE_DATASTORE_METHOD, (m) => {
      if (!inCode(m.index)) return
      const name = resolveDatastoreTarget(scan, globals, g(m, 1))
      if (name === null) return
      const kind: CodeEdgeKind = g(m, 2) === 'GetAsync' ? 'reads' : 'writes'
      sink.addEdge(scan.fileId, `datastore:${name}`, kind, li + 1)
    })

    // AnalyticsService:LogCustomEvent / LogEconomyEvent (receiver or service alias)
    eachMatch(line, RE_ANALYTICS_LOG, (m) => {
      if (!inCode(m.index)) return
      const receiver = g(m, 1)
      if (receiver !== 'AnalyticsService' && scan.serviceBindings.get(receiver) !== 'AnalyticsService') {
        return
      }
      trackEvent(scan, sink, g(m, 4), li)
    })

    // game:GetService("AnalyticsService"):LogCustomEvent(...)
    eachMatch(line, RE_ANALYTICS_INLINE, (m) => {
      if (!inCode(m.index)) return
      trackEvent(scan, sink, g(m, 4), li)
    })

    // NEXUS telemetry: Telemetry.track("...") / NexusTelemetry:Track("...")
    eachMatch(line, RE_TELEMETRY_TRACK, (m) => {
      if (!inCode(m.index)) return
      const receiver = g(m, 1).toLowerCase()
      if (receiver !== 'telemetry' && receiver !== 'nexustelemetry') return
      trackEvent(scan, sink, g(m, 3), li)
    })
  }
}

function trackEvent(scan: FileScan, sink: ScanSink, name: string, lineIndex: number): void {
  if (name === '') return
  const id = `event:${name}`
  sink.addNode({ id, kind: 'analytics_event', name, meta: { name } })
  sink.addEdge(scan.fileId, id, 'tracks', lineIndex + 1)
}

/**
 * Resolve a remote receiver expression to a node id.
 *
 *  - dotted receivers (`remotes.ThrowRequest`) resolve by their last segment;
 *  - simple identifiers resolve via local bindings, or when the identifier
 *    matches a project-known remote name;
 *  - unknown names are only materialized for receivers that carry the remote
 *    signal themselves (dot access or an explicit binding).
 */
function resolveRemoteTarget(
  scan: FileScan,
  globals: GlobalSymbols,
  receiver: string,
  method: string,
  trustName = false,
): { id: string; node: CodeNode } | null {
  let name: string
  if (receiver.includes('.')) {
    const segments = receiver.split('.')
    name = segments[segments.length - 1] ?? ''
  } else if (trustName) {
    // Name came from a WaitForChild("...") literal directly chained to a
    // remote-only method call, so it is safe to trust as a remote name.
    name = receiver
  } else {
    const bound = scan.remoteBindings.get(receiver)
    if (bound !== undefined) {
      name = bound
    } else if (globals.remoteEvents.has(receiver) || globals.remoteFunctions.has(receiver)) {
      name = receiver
    } else {
      return null
    }
  }
  if (!IDENT_RE.test(name)) return null
  const prefix = globals.remoteFunctions.has(name)
    ? 'remotefn'
    : globals.remoteEvents.has(name)
      ? 'remote'
      : FUNCTION_METHODS.has(method)
        ? 'remotefn'
        : 'remote'
  const kind: CodeNode['kind'] = prefix === 'remotefn' ? 'remote_function' : 'remote_event'
  const id = `${prefix}:${name}`
  return { id, node: { id, kind, name, meta: { name } } }
}

/** Resolve a datastore receiver: binding first, then project-known datastore name. */
function resolveDatastoreTarget(scan: FileScan, globals: GlobalSymbols, receiver: string): string | null {
  const bound = scan.datastoreBindings.get(receiver)
  if (bound !== undefined) return bound
  if (globals.datastores.has(receiver)) return receiver
  return null
}
