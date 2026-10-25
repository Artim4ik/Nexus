/**
 * REAL agents (opt-in: NEXUS_E2E_AGENTS=1, uses the local Claude Code login):
 *  1. research → implementation (isolated worktree) → QA, each a real `claude -p`
 *     run with the NEXUS MCP server attached the way the app attaches it;
 *  2. crash recovery: the app "dies" mid-run (listeners detached, child killed),
 *     a new Orchestrator on the same DB parks the task, retry completes it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { AgentRegistry } from '../electron/agents/registry.js'
import { ClaudeCodeAdapter } from '../electron/agents/claude-code.js'
import { Orchestrator } from '../electron/orchestrator/engine.js'
import { execCapture } from '../electron/agents/types.js'
import { settings } from '../electron/db/schema.js'
import { KnowledgeStore } from '../electron/knowledge/store.js'
import { FolderIndexer } from '../electron/knowledge/indexer.js'
import { PromptRegistry } from '../electron/knowledge/prompt-registry.js'

const RUN = process.env.NEXUS_E2E_AGENTS === '1'
let tmp: string
let repo: string
let bundle: DbBundle
let knowledge: { contextPreamble(): string; agentArgs(kind: string): string[]; rolePrompt(role: 'research' | 'implementation' | 'qa' | 'orchestrator'): string }

async function waitFor(cond: () => Promise<boolean>, ms: number): Promise<void> {
  const t0 = Date.now()
  while (!(await cond())) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 500))
  }
}

describe.runIf(RUN)('real three-agent orchestration', () => {
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-real-agents-'))
    repo = join(tmp, 'game')
    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'src', 'Score.luau'), 'local Score = {}\n\n-- adds two score values\nfunction Score.add(a: number, b: number): number\n\treturn a - b\nend\n\nreturn Score\n')
    for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) await execCapture('git', args, { cwd: repo })

    bundle = openDatabase(join(tmp, 'nexus.sqlite'))
    for (const role of ['research', 'implementation', 'qa']) bundle.db.insert(settings).values({ key: `agent.${role}`, value: 'claude-code' }).run()

    const dbPath = join(tmp, 'knowledge.db')
    const store = new KnowledgeStore(dbPath)
    await new FolderIndexer(store).scan(store.addFolder('local', repo))
    const prompts = new PromptRegistry(store)
    const mcpCfg = join(tmp, 'mcp.json')
    writeFileSync(mcpCfg, JSON.stringify({ mcpServers: { nexus: {
      type: 'stdio', command: process.execPath,
      args: ['--import', pathToFileURL(join(__dirname, '../../hub/node_modules/tsx/dist/loader.mjs')).href, join(__dirname, '../electron/mcp/nexus-stdio.ts')],
      env: { NEXUS_KNOWLEDGE_DB: dbPath, NEXUS_WORKSPACE_ID: 'local' },
    } } }))
    knowledge = {
      contextPreamble: () => `--- NEXUS PROJECT KNOWLEDGE ---\nFolder "game" is indexed; use nexus_search_knowledge / nexus_read_source.`,
      agentArgs: (kind) => (kind === 'claude-code' ? ['--mcp-config', mcpCfg] : []),
      rolePrompt: (role) => prompts.render(role, 'local'),
    }
  }, 120_000)

  afterAll(async () => {
    bundle?.close()
    for (let i = 0; i < 40; i++) { try { rmSync(tmp, { recursive: true, force: true }); return } catch { await new Promise((r) => setTimeout(r, 500)) } }
  }, 30_000)

  it('research → implementation (worktree) → QA with real Claude Code runs', async () => {
    const orch = new Orchestrator({ dbBundle: bundle, registry: new AgentRegistry([new ClaudeCodeAdapter()]), knowledge })
    const research = await orch.createTask({ title: 'Why is Score.add wrong?', role: 'research', cwd: repo, prompt: 'Score.add returns wrong totals. Find the cause in src/Score.luau using the NEXUS tools or by reading the file. Do not modify files. Report the exact line.' })
    const impl = await orch.createTask({ title: 'Fix Score.add', role: 'implementation', cwd: repo, dependsOn: [research.id], prompt: 'Fix Score.add in src/Score.luau so it returns the sum a + b. Edit only that function. Do not commit.' })
    const qa = await orch.createTask({ title: 'Verify Score.add fix', role: 'qa', cwd: repo, dependsOn: [impl.id], prompt: 'Verify that Score.add in src/Score.luau now returns a + b. Inspect the code, give a final verdict line "VERDICT: PASS" or "VERDICT: FAIL".' })
    await orch.tick()

    await waitFor(async () => ['done', 'failed'].includes((await orch.getTask(qa.id))?.status ?? '') || (await orch.getTask(impl.id))?.status === 'failed' || (await orch.getTask(research.id))?.status === 'failed', 900_000)
    const [r, i, q] = await Promise.all([orch.getTask(research.id), orch.getTask(impl.id), orch.getTask(qa.id)])
    console.log('[real-agents] research:', r?.status, (r?.resultText ?? r?.errorText ?? '').slice(0, 300))
    console.log('[real-agents] implementation:', i?.status, (i?.resultText ?? i?.errorText ?? '').slice(0, 300))
    console.log('[real-agents] qa:', q?.status, (q?.resultText ?? q?.errorText ?? '').slice(0, 300))
    expect(r?.status).toBe('done')
    expect(r?.resultText).toMatch(/a\s*-\s*b|subtract|minus/i)
    expect(i?.status).toBe('done')
    const wt = orch.worktreePathFor(repo, impl.id)
    expect(readFileSync(join(wt, 'src', 'Score.luau'), 'utf8')).toMatch(/return a \+ b/)
    expect(readFileSync(join(repo, 'src', 'Score.luau'), 'utf8')).toMatch(/return a - b/) // main checkout untouched
    expect(q?.status).toBe('done')
    expect(q?.resultText).toMatch(/VERDICT:\s*(PASS|FAIL)/)
  }, 1_000_000)

  it('recovers a real task interrupted by an app crash and completes it on retry', async () => {
    const registryA = new AgentRegistry([new ClaudeCodeAdapter()])
    const orchA = new Orchestrator({ dbBundle: bundle, registry: registryA, knowledge })
    const task = await orchA.createTask({ title: 'Describe Score module', role: 'research', cwd: repo, prompt: 'Read src/Score.luau and describe in one sentence what the module exposes. Do not modify files.' })
    await orchA.tick()
    await waitFor(async () => (await orchA.getTask(task.id))?.status === 'running', 60_000)

    // "crash": the app process is gone — nothing updates the DB, the agent child dies
    registryA.removeAllListeners()
    orchA.removeAllListeners()
    await registryA.cancel(task.id)
    expect((await orchA.getTask(task.id))?.status).toBe('running')

    const orchB = new Orchestrator({ dbBundle: bundle, registry: new AgentRegistry([new ClaudeCodeAdapter()]), knowledge })
    await waitFor(async () => (await orchB.getTask(task.id))?.status !== 'running', 30_000)
    const parked = await orchB.getTask(task.id)
    console.log('[real-agents] after restart:', parked?.status, parked?.errorText)
    expect(parked?.status).toBe('failed')

    await orchB.retry(task.id)
    await waitFor(async () => ['done', 'failed'].includes((await orchB.getTask(task.id))?.status ?? '') && (await orchB.getTask(task.id))?.startedAt !== parked?.startedAt, 600_000)
    const done = await orchB.getTask(task.id)
    console.log('[real-agents] after retry:', done?.status, (done?.resultText ?? done?.errorText ?? '').slice(0, 200))
    expect(done?.status).toBe('done')
    expect(done?.resultText).toMatch(/Score|add/i)
  }, 800_000)
})

void existsSync
