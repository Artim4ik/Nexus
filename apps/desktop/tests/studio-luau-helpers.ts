import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { z } from 'zod'

/** Extracted emulator shared by studio-luau tests and ad-hoc debugging. */

interface Inst {
  path: string
  className: string
  name: string
  props: Record<string, unknown>
  attrs: Record<string, string>
  parentPath: string | null
}

function makeDataModel() {
  const instances = new Map<string, Inst>()
  const add = (path: string, className: string): Inst => {
    const parentPath = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : null
    const inst: Inst = { path, className, name: path.split('.').pop()!, props: {}, attrs: {}, parentPath }
    instances.set(path, inst)
    return inst
  }
  for (const service of ['Workspace', 'StarterGui', 'ServerScriptService', 'ReplicatedStorage', 'StarterPlayer']) add(service, service)
  const scripts = new Map<string, string>([
    ['ServerScriptService.Main', '-- main\nprint("v1")\n'],
  ])
  return { instances, add, scripts }
}
type DataModel = ReturnType<typeof makeDataModel>

/* ---------------- tiny Luau pattern interpreter ---------------- */

function parseLuaValue(text: string): unknown {
  const t = text.trim()
  if (t === 'nil') return null
  if (t === 'true') return true
  if (t === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t
      .slice(1, -1)
      .replaceAll("\\'", "'")
      .replaceAll('\\"', '"')
      .replaceAll('\\\\', '\\')
      .replaceAll('\\n', '\n')
  }
  const ctor = /^(\w+)\.(?:new|fromRGB)\((.*)\)$/.exec(t)
  if (ctor) {
    const args = (ctor[2] ?? '').split(',').map((s) => Number(s.trim()))
    const map: Record<string, unknown> = { __type: ctor[1] }
    const keys: Record<string, string[]> = {
      Vector3: ['x', 'y', 'z'],
      Vector2: ['x', 'y'],
      UDim2: ['xs', 'xo', 'ys', 'yo'],
      UDim: ['scale', 'offset'],
      Color3: ['r', 'g', 'b'],
      BrickColor: ['number'],
    }
    const ks = keys[ctor[1]!]
    if (ks) ks.forEach((k, i) => (map[k] = args[i]))
    return map
  }
  if (/^Enum\./.test(t)) return { __type: 'Enum', token: t }
  throw new Error(`fake-luau: unsupported value literal: ${t.slice(0, 60)}`)
}

function resolve(dm: DataModel, path: string): Inst | undefined {
  return dm.instances.get(path)
}

/** Substitute in-scope variable names that hold string/number/boolean values. */
function substituteEnv(text: string, e: Map<string, unknown>): string {
  return text.replace(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g, (name) => {
    if (!e.has(name)) return name
    const v = e.get(name)
    if (typeof v === 'string') return v
    if (typeof v === 'number' || typeof v === 'boolean') return String(v)
    return name
  })
}

/** Execute the statement shapes emitted by the client's Luau builders. Errors → throw. */
function runFakeLuau(dm: DataModel, code: string): string {
  // rollbackByEditId sweep script: destroy every instance tagged with the editId
  if (code.includes('local function sweep') && code.includes('targetEditId')) {
    const m = /local targetEditId = (".*?"|'.*?')/.exec(code)
    const editId = m ? JSON.parse(m[1]!) : ''
    for (const [path, inst] of [...dm.instances]) {
      if (inst.attrs['NexusEditId'] === editId) dm.instances.delete(path)
    }
    return ''
  }
  const env = new Map<string, unknown>()
  const outputs: string[] = []
  const lines = code.split('\n')
  const substitute = (text: string): string => substituteEnv(text, env)

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!
    const line = raw.trim()
    // local function definitions (resolve/sweep) are opaque — semantics are
    // handled by the call sites and the sweep special-case above
    if (/^local function \w+\(/.test(raw)) {
      i++
      while (i < lines.length && lines[i] !== 'end') i++
      continue
    }
    if (/^return\b/.test(line)) continue
    let m: RegExpExecArray | null

    // local X = resolve('P')  /  local X, Y = resolve('P')  (builder path resolution)
    if ((m = /^local (\w+)(?:, (\w+))? = resolve\((["'])([\w.]*)\3\)$/.exec(line))) {
      const inst = resolve(dm, m[4]!) ?? null
      env.set(m[1]!, inst)
      if (m[2]) env.set(m[2]!, inst ? null : `Path not found: ${m[4]}`)
      continue
    }
    // local X = game.Path
    if ((m = /^local (\w+) = game\.([\w.]+)$/.exec(line))) {
      env.set(m[1]!, resolve(dm, m[2]!) ?? null)
      continue
    }
    // local X = Instance.new('Cls')
    if ((m = /^local (\w+) = Instance\.new\((['"])(\w+)\2\)$/.exec(line))) {
      const inst: Inst = { path: '(new)', className: m[3]!, name: '', props: {}, attrs: {}, parentPath: null }
      env.set(m[1]!, inst)
      continue
    }
    // local X = { 'a', 'b' }  /  local X = {}
    if ((m = /^local (\w+) = \{(.*)\}$/.exec(line))) {
      const inner = (m[2] ?? '').trim()
      env.set(m[1]!, inner ? inner.split(',').map((s) => parseLuaValue(s)) : [])
      continue
    }
    // local X = {}
    if ((m = /^local (\w+) = \{\}$/.exec(line))) {
      env.set(m[1]!, [])
      continue
    }
    // if not X then error('…') end   |   error(err or "fallback")
    if ((m = /^if not (\w+) then error\((.*)\) end$/.exec(line))) {
      if (!env.get(m[1]!)) {
        const argExpr = m[2]!
        const fallback = /^\w+ or (".*"|'.*')$/.exec(argExpr)
        throw new Error(fallback ? JSON.parse(fallback[1]!) : (parseLuaValue(argExpr) as string))
      }
      continue
    }
    // if X then X:Destroy() end
    if ((m = /^if (\w+) then (\w+):Destroy\(\) end$/.exec(line))) {
      const target = env.get(m[1]!) as Inst | null
      if (target && target.path !== '(new)') dm.instances.delete(target.path)
      continue
    }
    // X:SetAttribute('k', 'v')
    if ((m = /^(\w+):SetAttribute\((.+)\)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      const args = (m[2] ?? '').split(',').map((s) => parseLuaValue(s))
      inst.attrs[String(args[0])] = String(args[1])
      continue
    }
    // X:Destroy()
    if ((m = /^(\w+):Destroy\(\)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      if (inst && inst.path !== '(new)') dm.instances.delete(inst.path)
      continue
    }
    // X.Parent = Y
    if ((m = /^(\w+)\.Parent = (\w+)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      const parent = env.get(m[2]!) as Inst
      inst.parentPath = parent.path
      inst.name = inst.name || 'Instance'
      const basePath = parent.path === '(new)' ? undefined : parent.path
      if (basePath) {
        let candidate = `${basePath}.${inst.name}`
        let n = 1
        while (dm.instances.has(candidate)) candidate = `${basePath}.${inst.name}${++n}`
        inst.path = candidate
        dm.instances.set(candidate, inst)
      }
      continue
    }
    // pcall(function() X["K"] = V end) — per-property fault isolation
    if ((m = /^pcall\(function\(\) (.+) end\)$/.exec(line))) {
      execLoopBody(dm, [m[1]!], env)
      continue
    }
    // X["K"] = V (bracket assignment form used by the builders)
    if ((m = /^(\w+)\["([\w_]+)"\] = (.+)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      if (!inst || typeof inst !== 'object' || !('props' in inst)) throw new Error(`fake-luau: assignment to non-instance ${m[1]}`)
      const value = parseLuaValue(substitute(m[3]!))
      if (m[2] === 'Name' && typeof value === 'string') inst.name = value
      else inst.props[m[2]!] = value
      continue
    }
    // X.Prop = value  (instance property; .Name renames the instance)
    if ((m = /^(\w+)\.(\w+) = (.+)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      if (!inst || typeof inst !== 'object' || !('props' in inst)) throw new Error(`fake-luau: assignment to non-instance ${m[1]}`)
      const value = parseLuaValue(substitute(m[3]!))
      if (m[2] === 'Name' && typeof value === 'string') {
        inst.name = value
      } else {
        inst.props[m[2]!] = value
      }
      continue
    }
    // for _, c in ipairs(game:GetDescendants()) do  → handle the known loops
    if (/^for _, c in ipairs\(game:GetDescendants\(\)\) do$/.test(line)) {
      const descendants = [...dm.instances.values()]
      let j = i + 1
      const body: string[] = []
      while (j < lines.length && lines[j]!.trim() !== 'end') {
        body.push(lines[j]!)
        j++
      }
      i = j
      for (const c of descendants) {
        const loopEnv = new Map(env)
        loopEnv.set('c', c)
        execLoopBody(dm, body, loopEnv)
      }
      continue
    }
    // for _, pair in ipairs(X) do … end / for _, id in ipairs(X) do … end
    if ((m = /^for _, (\w+) in ipairs\((\w+)\) do$/.exec(line))) {
      const list = env.get(m[2]!) as unknown[]
      let j = i + 1
      const body: string[] = []
      while (j < lines.length && lines[j]!.trim() !== 'end') {
        body.push(lines[j]!)
        j++
      }
      i = j
      for (const item of list ?? []) {
        const loopEnv = new Map(env)
        loopEnv.set(m[1]!, item)
        execLoopBody(dm, body, loopEnv)
      }
      continue
    }
    // print("__NEXUS_VERIFY__" .. table.concat(__nexus_parts, ","))
    if ((m = /^print\("__NEXUS_VERIFY__" \.\. table\.concat\((\w+), ","\)\)$/.exec(line))) {
      outputs.push(`__NEXUS_VERIFY__${(env.get(m[1]!) as string[]).join(',')}`)
      continue
    }
    if ((m = /^print\((.+)\)$/.exec(line))) {
      const expr = m[1]!
      const parts = expr.split('..').map((s) => substitute(s.trim()))
      outputs.push(parts.map((p) => parseLuaValue(p)).join(''))
      continue
    }
    // multi-line `if X then … end` (rollback property restores)
    if ((m = /^if (\w+) then$/.exec(line))) {
      let j = i + 1
      const body: string[] = []
      while (j < lines.length && lines[j]!.trim() !== 'end') {
        body.push(lines[j]!)
        j++
      }
      i = j
      if (env.get(m[1]!)) execLoopBody(dm, body, env)
      continue
    }
    if (line === 'end' || line === 'do' || line === 'task.wait()' || line === '') continue
    throw new Error(`fake-luau: unrecognized statement: ${line.slice(0, 100)}`)
  }
  return outputs.join('\n')
}

function execLoopBody(dm: DataModel, body: string[], env: Map<string, unknown>): void {
  for (const raw of body) {
    const line = raw.trim()
    let m: RegExpExecArray | null
    if ((m = /^local a = c:GetAttribute\('(.+)'\)$/.exec(line))) {
      const c = env.get('c') as Inst
      env.set('a', c.attrs[m[1]!] ?? null)
      continue
    }
    if ((m = /^local (\w+) = (\w+)\[(\d+)\]$/.exec(line))) {
      const t = env.get(m[2]!) as unknown[]
      env.set(m[1]!, t?.[Number(m[3]) - 1])
      continue
    }
    if ((m = /^if a then __nexus_found\[a\] = true end$/.exec(line))) {
      const a = env.get('a')
      const found = env.get('__nexus_found') as Record<string, boolean>
      if (a) found[String(a)] = true
      continue
    }
    if ((m = /^if a then table\.insert\((\w+), \{ c, a \}\) end$/.exec(line))) {
      const a = env.get('a')
      if (a) (env.get(m[1]!) as unknown[]).push([env.get('c'), a])
      continue
    }
    if ((m = /^table\.insert\((\w+), (.+)\)$/.exec(line))) {
      const expr = m[2]!
      // tostring(__nexus_found[id] == true)
      const inner = /tostring\((\w+)\[(\w+)\] == true\)/.exec(expr)
      if (inner) {
        const found = env.get(inner[1]!) as Record<string, boolean>
        const id = env.get(inner[2]!) as string
        ;(env.get(m[1]!) as unknown[]).push(found?.[String(id)] === true ? 'true' : 'false')
        continue
      }
      ;(env.get(m[1]!) as unknown[]).push(parseLuaValue(expr))
      continue
    }
    if ((m = /^if table\.find\((\w+), (\w+)\[(\d+)\]\) then (\w+)\[(\d+)\]:Destroy\(\) end$/.exec(line))) {
      const list = (env.get(m[1]!) as unknown[]).map(String)
      const pair = env.get(m[2]!) as unknown[]
      const a = String(pair?.[Number(m[3]) - 1])
      if (list.includes(a)) {
        const target = env.get(m[4]!) as unknown[]
        const inst = target?.[Number(m[5]) - 1] as Inst
        if (inst && inst.path !== '(new)') dm.instances.delete(inst.path)
      }
      continue
    }
    if (/^return\b/.test(line)) continue
    // method calls inside if/pcall bodies
    if ((m = /^(\w+):Destroy\(\)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      if (inst && inst.path !== '(new)') dm.instances.delete(inst.path)
      continue
    }
    if ((m = /^(\w+):SetAttribute\((.+)\)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      const args = (m[2] ?? '').split(',').map((x) => parseLuaValue(substituteEnv(x.trim(), env)))
      inst.attrs[String(args[0])] = String(args[1])
      continue
    }
    // bracket assignment inside pcall/if bodies (builder form)
    if ((m = /^(\w+)\["([\w_]+)"\] = (.+)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      if (!inst || typeof inst !== 'object' || !('props' in inst)) throw new Error(`fake-luau: assignment to non-instance ${m[1]}`)
      const value = parseLuaValue(substituteEnv(m[3]!, env))
      if (m[2] === 'Name' && typeof value === 'string') inst.name = value
      else inst.props[m[2]!] = value
      continue
    }
    // plain instance-property assignments inside loop/if bodies
    if ((m = /^(\w+)\.(\w+) = (.+)$/.exec(line))) {
      const inst = env.get(m[1]!) as Inst
      if (!inst || typeof inst !== 'object' || !('props' in inst)) throw new Error(`fake-luau: assignment to non-instance ${m[1]}`)
      const value = parseLuaValue(substituteEnv(m[3]!, env))
      if (m[2] === 'Name' && typeof value === 'string') inst.name = value
      else inst.props[m[2]!] = value
      continue
    }
    if (line === 'end') continue
    throw new Error(`fake-luau loop body: unrecognized statement: ${line.slice(0, 100)}`)
  }
}

/* ---------------- fake Studio MCP server (real toolset only) ---------------- */

async function makeLiveLikeServer(dm: DataModel): Promise<InMemoryTransport> {
  const server = new McpServer({ name: 'fake-roblox-studio-live-like', version: '1.0' })
  const stripGame = (p: string): string => (p.startsWith('game.') ? p.slice(5) : p)

  server.registerTool(
    'execute_luau',
    {
      description: 'execute Luau in the Edit context (chunk batches with task.wait())',
      inputSchema: z.object({ code: z.string(), context: z.string().optional() }),
    },
    async ({ code }) => {
      try {
        const out = runFakeLuau(dm, code)
        return { content: [{ type: 'text', text: out }] }
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: String(e) }] }
      }
    },
  )
  server.registerTool(
    'multi_edit',
    {
      description: 'edit script source',
      inputSchema: z.object({ file_path: z.string(), edits: z.array(z.object({ old_string: z.string(), new_string: z.string() })) }),
    },
    async ({ file_path, edits }) => {
      const p = stripGame(file_path)
      let src = dm.scripts.get(p) ?? ''
      for (const e of edits) src = src.replace(e.old_string, e.new_string)
      dm.scripts.set(p, src)
      return { content: [{ type: 'text', text: 'ok' }] }
    },
  )
  server.registerTool(
    'script_read',
    {
      description: 'read a script',
      inputSchema: z.object({ target_file: z.string() }),
    },
    async ({ target_file }) => {
      const src = dm.scripts.get(stripGame(target_file)) ?? ''
      const numbered = src.split('\n').map((l, i) => `L${i + 1}: ${l}`).join('\n')
      return { content: [{ type: 'text', text: numbered }] }
    },
  )
  server.registerTool(
    'inspect_instance',
    {
      description: 'inspect an instance and its properties',
      inputSchema: z.object({ path: z.string() }),
    },
    async ({ path }) => {
      const inst = dm.instances.get(stripGame(path))
      if (!inst) return { isError: true, content: [{ type: 'text', text: 'instance not found' }] }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              path: inst.path,
              className: inst.className,
              name: inst.name,
              properties: { className: inst.className, name: inst.name, ...inst.props },
            }),
          },
        ],
      }
    },
  )
  server.registerTool(
    'search_game_tree',
    { description: 'hierarchy', inputSchema: z.object({}) },
    async () => ({ content: [{ type: 'text', text: JSON.stringify({ children: [...dm.instances.keys()] }) }] }),
  )

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  return clientTransport
}


export { makeDataModel, runFakeLuau, makeLiveLikeServer }
export type { DataModel, Inst }
