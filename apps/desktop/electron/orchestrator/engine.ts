/**
 * Task orchestration engine: dependency graph, human approval gates,
 * subagent dispatch (real agent processes via AgentRegistry), worktree
 * isolation for implementation tasks, event log + persistence.
 */
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { eq, desc, asc, and } from 'drizzle-orm'
import type { DbBundle } from '../db/index.js'
import type { AgentRegistry } from '../agents/registry.js'
import { validateTaskGraph } from '@nexus/shared'
import type { AgentEvent, TaskRecord, TaskStatus, SubagentRole } from '@nexus/shared'
import { buildTaskPrompt, ROLE_SPECS } from './prompts.js'
import { createWorktree, gitToplevel, isGitRepo, worktreePath } from './worktree.js'
import { tasks, taskEvents, agentLogs, settings } from '../db/schema.js'

type TaskRow = typeof tasks.$inferSelect

export interface OrchestratorDeps {
  dbBundle: DbBundle
  registry: AgentRegistry
  /** NEXUS knowledge: compact context for new runs + CLI args attaching the NEXUS MCP server. */
  knowledge?: { contextPreamble(): string; agentArgs(kind: string): string[]; rolePrompt?(role: SubagentRole): string }
}

function rowToRecord(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    workspaceProjectId: row.projectId ?? undefined,
    title: row.title,
    description: row.description,
    role: row.role,
    status: row.status,
    dependsOn: row.dependsOn ?? [],
    needsApproval: row.needsApproval,
    prompt: row.prompt,
    cwd: row.cwd ?? undefined,
    createdAt: row.createdAt,
    startedAt: row.startedAt ?? undefined,
    finishedAt: row.finishedAt ?? undefined,
    agentKind: row.agentKind ?? undefined,
    resultText: row.resultText ?? undefined,
    diff: row.diff ?? undefined,
    errorText: row.errorText ?? undefined,
    logIds: row.logIds ?? [],
  }
}

export class Orchestrator extends EventEmitter {
  private scheduling = false

  constructor(private deps: OrchestratorDeps) {
    super()
    // forward agent events to listeners (UI live log)
    deps.registry.on('agent-event', (payload: { taskId: string; kind: string; ev: AgentEvent }) => {
      void this.logAgentEvent(payload.taskId, payload.ev)
      this.emit('agent-event', payload)
    })
    void this.recoverInterruptedTasks()
  }

  /**
   * Crash recovery: tasks found in 'running' at startup were executing when
   * the app died — their agent processes are gone. Park them as 'failed'
   * with an explicit reason (retry is the resume path); the persisted event
   * log and agent output act as the checkpoint for post-mortem.
   */
  async recoverInterruptedTasks(): Promise<number> {
    const all = await this.listTasks()
    const stuck = all.filter((t) => t.status === 'running')
    for (const task of stuck) {
      await this.addEvent(task.id, 'status', 'app restarted while task was running — agent process lost, marked failed (retry to resume)')
      await this.patchTask(task.id, {
        status: 'failed',
        errorText: 'NEXUS restarted while this task was running; the agent process was lost. Retry to re-run it.',
        finishedAt: new Date().toISOString(),
      })
    }
    if (stuck.length > 0) this.emit('recovered', { count: stuck.length })
    return stuck.length
  }

  private get db() {
    return this.deps.dbBundle.db
  }

  /* ---------------- CRUD ---------------- */

  async createTask(input: {
    title: string
    role: SubagentRole
    description?: string
    prompt?: string
    projectId?: string
    cwd?: string
    dependsOn?: string[]
    needsApproval?: boolean
  }): Promise<TaskRecord> {
    const id = randomUUID()
    const now = new Date().toISOString()
    const row: TaskRow = {
      id,
      projectId: input.projectId ?? null,
      title: input.title,
      description: input.description ?? '',
      role: input.role,
      status: 'pending',
      dependsOn: input.dependsOn ?? [],
      needsApproval: input.needsApproval ?? false,
      prompt: input.prompt ?? input.description ?? '',
      cwd: input.cwd ?? null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      agentKind: null,
      resultText: null,
      diff: null,
      errorText: null,
      logIds: [],
    }
    await this.db.insert(tasks).values(row)
    await this.addEvent(id, 'status', `created (${input.role})`)
    this.emit('task-changed', rowToRecord(row))
    return rowToRecord(row)
  }

  async listTasks(): Promise<TaskRecord[]> {
    const rows = await this.db.select().from(tasks).orderBy(asc(tasks.createdAt))
    return rows.map(rowToRecord)
  }

  async getTask(id: string): Promise<TaskRecord | null> {
    const rows = await this.db.select().from(tasks).where(eq(tasks.id, id))
    return rows[0] ? rowToRecord(rows[0]) : null
  }

  async taskEventLog(taskId: string): Promise<Array<{ id: string; taskId: string; ts: number; kind: string; text: string }>> {
    const rows = await this.db.select().from(taskEvents).where(eq(taskEvents.taskId, taskId)).orderBy(asc(taskEvents.ts))
    return rows
  }

  async agentLog(taskId: string): Promise<AgentEvent[]> {
    const rows = await this.db.select().from(agentLogs).where(eq(agentLogs.taskId, taskId)).orderBy(asc(agentLogs.ts))
    return rows.map((r) => r.ev as AgentEvent)
  }

  private async addEvent(taskId: string, kind: 'status' | 'agent' | 'approval' | 'note', text: string): Promise<void> {
    await this.db.insert(taskEvents).values({ id: randomUUID(), taskId, ts: Date.now(), kind, text })
  }

  private async logAgentEvent(taskId: string, ev: AgentEvent): Promise<void> {
    await this.db.insert(agentLogs).values({ id: randomUUID(), taskId, ts: Date.now(), ev })
  }

  private async patchTask(id: string, patch: Partial<TaskRow>): Promise<TaskRecord | null> {
    await this.db.update(tasks).set(patch).where(eq(tasks.id, id))
    const t = await this.getTask(id)
    if (t) this.emit('task-changed', t)
    return t
  }

  /* ---------------- lifecycle ---------------- */

  async approve(id: string): Promise<TaskRecord | null> {
    await this.addEvent(id, 'approval', 'approved by user')
    const t = await this.patchTask(id, { status: 'ready' })
    await this.tick()
    return t
  }

  async reject(id: string): Promise<TaskRecord | null> {
    await this.addEvent(id, 'approval', 'rejected by user')
    return this.patchTask(id, { status: 'rejected', finishedAt: new Date().toISOString() })
  }

  async cancel(id: string): Promise<TaskRecord | null> {
    if (this.deps.registry.isRunning(id)) await this.deps.registry.cancel(id)
    await this.addEvent(id, 'status', 'cancelled by user')
    return this.patchTask(id, { status: 'cancelled', finishedAt: new Date().toISOString() })
  }

  async retry(id: string): Promise<TaskRecord | null> {
    await this.addEvent(id, 'status', 'retry queued')
    const task = await this.patchTask(id, { status: 'pending', errorText: null, resultText: null, diff: null, startedAt: null, finishedAt: null })
    // nothing else schedules a lone retried task (no periodic tick) — without this, Retry in the UI never ran
    await this.tick()
    return task
  }

  /** Pick the agent binary for a role from settings, else first installed. */
  private async pickAgent(role: SubagentRole): Promise<string> {
    const roleKey = `agent.${role}`
    const rows = await this.db.select().from(settings)
    const pref = rows.find((r) => r.key === roleKey)?.value
    if (pref) return pref
    const discovered = await this.deps.registry.discoverCached()
    const installed = discovered.filter((d) => d.installed)
    if (installed.length === 0) throw new Error('no installed agent CLI found (see Integrations)')
    // Prefer claude-code for interactive-ish roles, codex otherwise
    const preferred = role === 'research' ? installed.find((d) => d.kind === 'claude-code') : undefined
    return (preferred ?? installed[0]!).kind
  }

  /**
   * Scheduler tick: promote pending→ready, honor approval gates, launch
   * eligible tasks (serial launches; agent CLIs manage their own parallelism
   * internally and worktrees prevent write collisions).
   */
  async tick(): Promise<void> {
    if (this.scheduling) return
    this.scheduling = true
    try {
      const all = await this.listTasks()
      const err = validateTaskGraph(all)
      if (err) {
        this.emit('error', new Error(err))
        return
      }
      const byId = new Map(all.map((t) => [t.id, t]))
      const depsMet = (t: TaskRecord): boolean =>
        t.dependsOn.every((dep) => {
          const d = byId.get(dep)
          return d !== undefined && (d.status === 'done' || d.status === 'rejected')
        })
      // Hold for human approval
      for (const task of all) {
        if (task.status === 'pending' && task.needsApproval && depsMet(task)) {
          await this.patchTask(task.id, { status: 'awaiting_approval' })
          await this.addEvent(task.id, 'approval', 'waiting for human approval')
        }
      }
      // Launch: fresh pending tasks without gates + tasks approved to 'ready'
      const eligible = all.filter(
        (t) => depsMet(t) && ((t.status === 'pending' && !t.needsApproval) || t.status === 'ready'),
      )
      for (const task of eligible) {
        await this.patchTask(task.id, { status: 'ready' })
        await this.launch(task)
      }
    } finally {
      this.scheduling = false
    }
  }

  private async launch(task: TaskRecord): Promise<void> {
    if (!task.cwd) {
      await this.patchTask(task.id, { status: 'failed', errorText: 'task has no working directory', finishedAt: new Date().toISOString() })
      return
    }
    const role = ROLE_SPECS[task.role]
    let cwd = task.cwd
    let worktree: string | undefined

    if (role.sandbox === 'workspace-write') {
      const isRepo = await isGitRepo(cwd)
      if (isRepo) {
        try {
          // task.cwd may BE a stale worktree (retry after crash) — worktrees
          // always hang off the main repository top-level, never nested
          const repoRoot = await gitToplevel(cwd)
          const wt = await createWorktree(repoRoot, task.id)
          worktree = wt.path
          cwd = wt.path
          await this.addEvent(task.id, 'status', `isolated worktree ${wt.branch}`)
        } catch (e) {
          await this.patchTask(task.id, { status: 'failed', errorText: `worktree setup failed: ${String(e)}`, finishedAt: new Date().toISOString() })
          return
        }
      }
    }

    let agentKind: string
    try {
      agentKind = await this.pickAgent(task.role)
    } catch (e) {
      await this.patchTask(task.id, { status: 'failed', errorText: String(e), finishedAt: new Date().toISOString() })
      return
    }

    await this.patchTask(task.id, {
      status: 'running',
      startedAt: new Date().toISOString(),
      agentKind,
      cwd,
    })
    await this.addEvent(task.id, 'status', `dispatched to ${agentKind} (${role.title})${worktree ? ' [worktree]' : ''}`)

    const { registry, knowledge } = this.deps
    const prompt = buildTaskPrompt(task.role, task.prompt, knowledge?.contextPreamble(), knowledge?.rolePrompt?.(task.role))
    try {
      await registry.run(agentKind, task.id, {
        prompt,
        cwd,
        images: [],
        timeoutMs: 20 * 60_000,
        extraArgs: knowledge?.agentArgs(agentKind) ?? [],
        sandbox: role.sandbox,
      })
      // completion handled via agent-event finished (see constructor forward)
      this.awaitFinish(task.id)
    } catch (e) {
      await this.patchTask(task.id, { status: 'failed', errorText: String(e), finishedAt: new Date().toISOString() })
      await this.tick()
    }
  }

  private awaitFinish(taskId: string): void {
    const handler = async (payload: { taskId: string; ev: AgentEvent }) => {
      if (payload.taskId !== taskId || payload.ev.type !== 'finished') return
      this.deps.registry.off('agent-event', handler)
      const fin = payload.ev
      const current = await this.getTask(taskId)
      if (!current || current.status === 'cancelled') return
      await this.patchTask(taskId, {
        status: fin.ok ? 'done' : 'failed',
        resultText: fin.resultText ?? null,
        diff: fin.diff ?? null,
        errorText: fin.ok ? null : (fin.resultText ?? `agent exited with code ${fin.exitCode}`),
        finishedAt: new Date().toISOString(),
      })
      this.emit('task-finished', { taskId, ok: fin.ok })
      this.emit('notify', {
        kind: 'agent_task_done',
        title: fin.ok ? 'Agent task completed' : 'Agent task failed',
        body: (await this.getTask(taskId))?.title ?? taskId,
      })
      await this.tick() // dependents may now be eligible
    }
    this.deps.registry.on('agent-event', handler)
  }

  /**
   * Flagship closed-loop investigation: funnel drop → research →
   * implementation (worktree) → QA. Returns the three linked task records.
   */
  async createInvestigationTasks(input: {
    title: string
    funnelContext: string // measurable stats + cohort info
    eventId: string
    relatedNodes: Array<{ name: string; instancePath?: string; kind: string }>
    projectRoot: string
    projectId?: string
    fixInstructions?: string
    approvalGate?: boolean
  }): Promise<{ research: TaskRecord; implementation: TaskRecord; qa: TaskRecord }> {
    const base = {
      projectId: input.projectId,
      cwd: input.projectRoot,
    }
    const related = input.relatedNodes
      .map((n) => `- ${n.name} (${n.kind}${n.instancePath ? ` @ ${n.instancePath}` : ''})`)
      .join('\n')

    const research = await this.createTask({
      title: `[Research] ${input.title}`,
      role: 'research',
      ...base,
      prompt: [
        `Players drop off at funnel event "${input.eventId}".`,
        '',
        'Measured funnel data:',
        input.funnelContext,
        '',
        'Code locations linked to this event (from the Visual Brain index):',
        related || '(no linked scripts found — search the project for the event name)',
        '',
        'Diagnose the most likely cause. Inspect the linked scripts and their callers.',
        'Distinguish confirmed defects from statistical hypotheses.',
      ].join('\n'),
    })

    const implementation = await this.createTask({
      title: `[Implement] ${input.title}`,
      role: 'implementation',
      ...base,
      dependsOn: [research.id],
      needsApproval: input.approvalGate ?? true,
      prompt: [
        `Implement a minimal, safe fix for the "${input.eventId}" drop-off investigated in the previous task.`,
        input.fixInstructions ?? 'Follow the research report recommendation. Keep the diff minimal.',
        '',
        'Constraints: no refactors of unrelated code; preserve instance references and data flows.',
      ].join('\n'),
    })

    const qa = await this.createTask({
      title: `[QA] ${input.title}`,
      role: 'qa',
      ...base,
      dependsOn: [implementation.id],
      prompt: [
        `Validate the fix for the "${input.eventId}" drop-off implemented by the previous task.`,
        'Review the diff, check regressions around the touched code, run available tests.',
        'Verdict: PASS or FAIL with evidence.',
      ].join('\n'),
    })

    await this.tick()
    return { research, implementation, qa }
  }

  worktreePathFor(projectRoot: string, taskId: string): string {
    return worktreePath(projectRoot, taskId)
  }
}
