/**
 * Task orchestration engine: dependency graph, human approval gates,
 * subagent dispatch (real agent processes via AgentRegistry), worktree
 * isolation for implementation tasks, event log + persistence.
 *
 * STEP 0 closed loop:
 *  - dependency handoff: dependent tasks receive a compact summary of their
 *    dependencies' results (verdict / report / diff) in their prompt;
 *  - QA runs IN the implementation's worktree and must return a structured
 *    JSON verdict; FAIL automatically spawns a fix round (bounded), then
 *    escalates to a human;
 *  - rejection cascades: dependents of a rejected task are cancelled;
 *  - policies: per-role timeouts, launch concurrency, transient-error retries
 *    with backoff, bounded QA fix rounds, global stop/resume;
 *  - agent CLI sessions are persisted and resumed on retry (`--resume`);
 *  - after QA PASS the implementation worktree can be merged back into the
 *    main checkout (merge conflicts become a new agent task).
 */
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { eq, desc, asc, and } from 'drizzle-orm'
import type { DbBundle } from '../db/index.js'
import type { AgentRegistry } from '../agents/registry.js'
import { validateTaskGraph, extractQaVerdict, extractTaskPlan, validatePlanDependencies } from '@nexus/shared'
import type { AgentEvent, QaVerdict, TaskRecord, TaskStatus, SubagentRole } from '@nexus/shared'
import { buildTaskPrompt, ROLE_SPECS, buildHandoffSection } from './prompts.js'
import {
  createWorktree,
  gitToplevel,
  isGitRepo,
  isNexusWorktreePath,
  mergeWorktreeByPath,
  worktreePath,
} from './worktree.js'
import { DEFAULT_POLICIES, isTransientError, type OrchestratorPolicies } from './policies.js'
import { resolveRoleAgent } from './role-agent-selection.js'
import { selectDispatchBatch, type SchedulableTask } from './scheduler-v2.js'
import { tasks, taskEvents, agentLogs, settings } from '../db/schema.js'
import { execCapture } from '../agents/types.js'

type TaskRow = typeof tasks.$inferSelect

/** Description marker: implementation fix-round tasks reuse the chain's worktree. */
export const FIX_ROUND_MARKER = 'nexus-fix-round:'
/** Description marker: task must run directly on the main checkout (merge-conflict resolution). */
export const NO_ISOLATE_MARKER = 'nexus-no-isolate'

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
    acceptanceCriteria: row.acceptanceCriteria ?? [],
    cwd: row.cwd ?? undefined,
    worktree: row.worktree ?? undefined,
    sessionId: row.sessionId ?? undefined,
    attempt: row.attempt,
    verdict: (row.verdict as TaskRecord['verdict']) ?? undefined,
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
  /** A completion during a dispatch tick must trigger another pass afterward. */
  private rerunScheduling = false
  /** Global stop: no new dispatches until resume() (running tasks were cancelled). */
  private stopped = false
  private policies: OrchestratorPolicies
  private deps: OrchestratorDeps
  /** Fairness cursor; restored as best effort on each new NEXUS process. */
  private lastScheduledProject?: string
  /** Retry tasks are stored as ready but must not dispatch before backoff expires. */
  private retryBackoffTimers = new Map<string, ReturnType<typeof setTimeout>>()

  private boundAgentEventHandler?: (payload: { taskId: string; kind: string; ev: AgentEvent }) => void

  constructor(deps: OrchestratorDeps, policies: Partial<OrchestratorPolicies> = {}) {
    super()
    this.deps = deps
    this.policies = { ...DEFAULT_POLICIES, ...policies }
    // forward agent events to listeners (UI live log)
    this.boundAgentEventHandler = (payload: { taskId: string; kind: string; ev: AgentEvent }) => {
      if (!this.isDbOpen() || this.stopped) return
      void this.logAgentEvent(payload.taskId, payload.ev)
      // persist the CLI session id as soon as the adapter reports it, so a
      // retry/crash-recovery can resume the same conversation
      if (payload.ev.type === 'started' && payload.ev.sessionId) {
        void this.patchTask(payload.taskId, { sessionId: payload.ev.sessionId })
      }
      this.emit('agent-event', payload)
    }
    deps.registry.on('agent-event', this.boundAgentEventHandler)
    void this.recoverInterruptedTasks()
  }

  dispose(): void {
    this.stopped = true
    for (const timer of this.retryBackoffTimers.values()) clearTimeout(timer)
    this.retryBackoffTimers.clear()
    if (this.boundAgentEventHandler) {
      this.deps.registry.off('agent-event', this.boundAgentEventHandler)
    }
    this.removeAllListeners()
  }

  /**
   * Crash recovery: tasks found in 'running' at startup were executing when
   * the app died — their agent processes are gone. Park them as 'failed'
   * with an explicit reason (retry is the resume path); the persisted event
   * log and agent output act as the checkpoint for post-mortem. The CLI
   * session id (if the adapter reported one) survives on the task and is
   * resumed on retry.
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

  private isDbOpen(): boolean {
    try {
      return Boolean(this.deps.dbBundle?.raw?.open)
    } catch {
      return false
    }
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
    acceptanceCriteria?: string[]
  }): Promise<TaskRecord> {
    // Never return a phantom task that was not actually persisted. The UI and
    // MCP caller must receive a failure if the SQLite database is closed.
    if (!this.isDbOpen()) {
      throw new Error('cannot create task: NEXUS database is unavailable')
    }
    // A single invalid dependency would otherwise poison the entire persisted
    // graph: tick() refuses to schedule ANY task when validateTaskGraph fails.
    // Validate before the first write, including MCP-created tasks.
    const deps = input.dependsOn ?? []
    if (new Set(deps).size !== deps.length) {
      throw new Error('task dependencies must be unique')
    }
    for (const depId of deps) {
      if (!depId || !(await this.getTask(depId))) {
        throw new Error('task dependency does not exist: ' + depId)
      }
    }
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
      acceptanceCriteria: input.acceptanceCriteria ?? [],
      cwd: input.cwd ?? null,
      worktree: null,
      sessionId: null,
      attempt: 0,
      verdict: null,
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
    if (!this.isDbOpen()) return []
    try {
      const rows = await this.db.select().from(tasks).orderBy(asc(tasks.createdAt))
      return rows.map(rowToRecord)
    } catch {
      return []
    }
  }

  async getTask(id: string): Promise<TaskRecord | null> {
    if (!this.isDbOpen()) return null
    try {
      const rows = await this.db.select().from(tasks).where(eq(tasks.id, id))
      return rows[0] ? rowToRecord(rows[0]) : null
    } catch {
      return null
    }
  }

  /**
   * Search through past tasks by keyword or query (e.g. "continue the tutorial drop investigation").
   * Prioritizes tasks with active/saved CLI sessions and matches on title, prompt, or role.
   */
  async searchTasks(query: string, limit = 10): Promise<TaskRecord[]> {
    const all = await this.listTasks()
    const q = query.toLowerCase().trim()
    const stripped = q
      .replace(/^(continue|resume)\s+(the\s+)?/i, '')
      .replace(/\s+investigation$/i, '')
      .trim()
    const terms = (stripped || q).split(/\s+/).filter((t) => t.length > 1)

    if (terms.length === 0) return all.slice(0, limit)

    const scored = all.map((t) => {
      let score = 0
      const titleLower = t.title.toLowerCase()
      const promptLower = t.prompt.toLowerCase()
      const roleLower = t.role.toLowerCase()

      if (titleLower.includes(stripped)) score += 100
      if (promptLower.includes(stripped)) score += 50
      if (t.id === query.trim()) score += 200

      for (const term of terms) {
        if (titleLower.includes(term)) score += 25
        if (promptLower.includes(term)) score += 15
        if (roleLower.includes(term)) score += 10
      }
      if (t.sessionId) score += 10 // prefer tasks with saved sessions

      return { task: t, score }
    })

    return scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score || b.task.createdAt.localeCompare(a.task.createdAt))
      .slice(0, limit)
      .map((s) => s.task)
  }

  /**
   * Finds a past task matching the query and continues its investigation,
   * reusing the persisted CLI session and passing forward the checkpoint context.
   */
  async continueInvestigation(
    query: string,
    instruction?: string,
  ): Promise<{ task: TaskRecord; resumedFromId: string; priorSessionId: string | null }> {
    const matches = await this.searchTasks(query, 5)
    if (matches.length === 0) {
      throw new Error(`No past tasks found matching "${query}"`)
    }
    const target = matches[0]!

    // If the target task failed or is waiting/ready, retry directly to preserve worktree & state
    if (['failed', 'ready', 'awaiting_approval'].includes(target.status)) {
      await this.retry(target.id)
      await this.patchTask(target.id, { status: 'ready', errorText: null })
      const updated = (await this.getTask(target.id))!
      return { task: updated, resumedFromId: target.id, priorSessionId: target.sessionId ?? null }
    }

    // If target task was done or running, spawn a continuation task linking to it
    const continuationPrompt = instruction
      ? `${instruction}\n\nContinuing prior investigation for "${target.title}".`
      : `Continue the previous investigation for "${target.title}". Prior objective: ${target.prompt}`

    const continuationTask = await this.createTask({
      title: `Continue: ${target.title}`,
      role: target.role,
      prompt: continuationPrompt,
      cwd: target.cwd,
      dependsOn: [target.id],
      acceptanceCriteria: target.acceptanceCriteria,
    })

    if (target.sessionId) {
      await this.patchTask(continuationTask.id, {
        sessionId: target.sessionId,
        worktree: target.worktree ?? null,
        status: 'ready',
      })
    } else {
      await this.patchTask(continuationTask.id, {
        status: 'ready',
      })
    }

    await this.addEvent(
      continuationTask.id,
      'status',
      `created continuation of task ${target.id} (resuming session ${target.sessionId ?? 'new'})`,
    )
    await this.tick()

    return {
      task: (await this.getTask(continuationTask.id))!,
      resumedFromId: target.id,
      priorSessionId: target.sessionId ?? null,
    }
  }

  async taskEventLog(taskId: string): Promise<Array<{ id: string; taskId: string; ts: number; kind: string; text: string }>> {
    if (!this.isDbOpen()) return []
    try {
      const rows = await this.db.select().from(taskEvents).where(eq(taskEvents.taskId, taskId)).orderBy(asc(taskEvents.ts))
      return rows
    } catch {
      return []
    }
  }

  async agentLog(taskId: string): Promise<AgentEvent[]> {
    if (!this.isDbOpen()) return []
    try {
      const rows = await this.db.select().from(agentLogs).where(eq(agentLogs.taskId, taskId)).orderBy(asc(agentLogs.ts))
      return rows.map((r) => r.ev as AgentEvent)
    } catch {
      return []
    }
  }

  private async addEvent(taskId: string, kind: 'status' | 'agent' | 'approval' | 'note', text: string): Promise<void> {
    if (!this.isDbOpen()) return
    try {
      await this.db.insert(taskEvents).values({ id: randomUUID(), taskId, ts: Date.now(), kind, text })
    } catch {
      /* db closing or closed */
    }
  }

  private async logAgentEvent(taskId: string, ev: AgentEvent): Promise<void> {
    if (!this.isDbOpen()) return
    try {
      await this.db.insert(agentLogs).values({ id: randomUUID(), taskId, ts: Date.now(), ev })
    } catch {
      /* db closing or closed */
    }
  }

  private async patchTask(id: string, patch: Partial<TaskRow>): Promise<TaskRecord | null> {
    if (!this.isDbOpen()) return null
    try {
      await this.db.update(tasks).set(patch).where(eq(tasks.id, id))
    } catch {
      return null
    }
    const t = await this.getTask(id)
    if (t) this.emit('task-changed', t)
    return t
  }

  /* ---------------- lifecycle ---------------- */

  async approve(id: string): Promise<TaskRecord | null> {
    const current = await this.getTask(id)
    if (!current || !current.needsApproval || current.status !== 'awaiting_approval') {
      throw new Error('task is not awaiting human approval')
    }
    // Compare-and-swap prevents concurrent/replayed approval calls from
    // reopening completed, rejected or already-running tasks.
    const changed = await this.db.update(tasks).set({ status: 'ready' })
      .where(and(eq(tasks.id, id), eq(tasks.status, 'awaiting_approval'), eq(tasks.needsApproval, true)))
      .returning({ id: tasks.id })
    if (changed.length !== 1) throw new Error('task approval state changed')
    await this.addEvent(id, 'approval', 'approved by user')
    const t = await this.getTask(id)
    if (t) this.emit('task-changed', t)
    await this.tick()
    return t
  }

  async reject(id: string): Promise<TaskRecord | null> {
    const current = await this.getTask(id)
    if (!current || !current.needsApproval || current.status !== 'awaiting_approval') {
      throw new Error('task is not awaiting human approval')
    }
    const changed = await this.db.update(tasks)
      .set({ status: 'rejected', finishedAt: new Date().toISOString() })
      .where(and(eq(tasks.id, id), eq(tasks.status, 'awaiting_approval'), eq(tasks.needsApproval, true)))
      .returning({ id: tasks.id })
    if (changed.length !== 1) throw new Error('task approval state changed')
    await this.addEvent(id, 'approval', 'rejected by user')
    const t = await this.getTask(id)
    if (t) this.emit('task-changed', t)
    // Rejected work never satisfies dependencies.
    await this.tick()
    return t
  }

  async cancel(id: string): Promise<TaskRecord | null> {
    const waiting = this.retryBackoffTimers.get(id)
    if (waiting) clearTimeout(waiting)
    this.retryBackoffTimers.delete(id)
    if (this.deps.registry.isRunning(id)) await this.deps.registry.cancel(id)
    await this.addEvent(id, 'status', 'cancelled by user')
    return this.patchTask(id, { status: 'cancelled', finishedAt: new Date().toISOString() })
  }

  /**
   * Manual retry. Preserves the persisted CLI sessionId so the agent resumes
   * its previous conversation (`claude --resume` / codex resume) instead of
   * starting from scratch.
   */
  async retry(id: string): Promise<TaskRecord | null> {
    // Explicit user retry supersedes any previous automatic backoff.
    const waiting = this.retryBackoffTimers.get(id)
    if (waiting) clearTimeout(waiting)
    this.retryBackoffTimers.delete(id)
    const task = await this.getTask(id)
    await this.addEvent(id, 'status', 'retry queued')
    const patched = await this.patchTask(id, {
      status: 'pending',
      errorText: null,
      resultText: null,
      diff: null,
      startedAt: null,
      finishedAt: null,
      attempt: (task?.attempt ?? 0) + 1,
      // sessionId deliberately kept: resume the agent session
    })
    // nothing else schedules a lone retried task (no periodic tick) — without this, Retry in the UI never ran
    await this.tick()
    return patched
  }

  /** Global "stop everything": cancel running tasks, pause the queue. */
  async stopAll(): Promise<number> {
    this.stopped = true
    const all = await this.listTasks()
    let n = 0
    for (const t of all) {
      if (t.status === 'running') {
        await this.cancel(t.id)
        n++
      }
    }
    this.emit('notify', {
      kind: 'orchestrator_stopped',
      title: 'Orchestrator stopped',
      body: `${n} running task(s) cancelled; the queue is paused until resume.`,
    })
    return n
  }

  /** Lift a global stop and re-enter the scheduler. */
  resume(): void {
    this.stopped = false
    void this.tick()
  }

  isStopped(): boolean {
    return this.stopped
  }

  /** Pick the agent binary for a role from settings, else first installed. */
  private async pickAgent(role: SubagentRole): Promise<string> {
    const roleKey = `agent.${role}`
    const rows = await this.db.select().from(settings)
    const pref = rows.find((r) => r.key === roleKey)?.value
    const discovered = await this.deps.registry.discoverCached()
    // Preferences must resolve to a REAL installed and authenticated CLI.
    // A stale preference must never silently dispatch to an unrelated provider.
    return resolveRoleAgent(role, pref, discovered)
  }

  /* ---------------- scheduler ---------------- */

  /**
   * Scheduler tick: cancel dependents of rejected tasks, promote pending→ready,
   * honor approval gates, launch eligible tasks within the concurrency limit.
   */
  async tick(): Promise<void> {
    if (this.scheduling) {
      this.rerunScheduling = true
      return
    }
    this.scheduling = true
    try {
      const all = await this.listTasks()
      const err = validateTaskGraph(all)
      if (err) {
        // EventEmitter throws when 'error' has no listener. A corrupt persisted
        // graph must be reported, not crash NEXUS or leave an unhandled tick.
        if (this.listenerCount('error') > 0) this.emit('error', new Error(err))
        else this.emit('notify', {
          kind: 'agent_task_escalation',
          title: 'Task dependency graph invalid',
          body: err,
        })
        return
      }
      const byId = new Map(all.map((t) => [t.id, t]))
      await this.cancelDependentsOfRejected(all)
      // deps must be genuinely DONE: rejected work is never "good enough"
      const depsMet = (t: TaskRecord): boolean =>
        t.dependsOn.every((dep) => byId.get(dep)?.status === 'done')
      // Hold for human approval
      for (const task of all) {
        if (task.status === 'pending' && task.needsApproval && depsMet(task)) {
          await this.patchTask(task.id, { status: 'awaiting_approval' })
          await this.addEvent(task.id, 'approval', 'waiting for human approval')
        }
      }
      if (this.stopped) return
      // Schedule many logical workers without exceeding actual provider/machine
      // capacity. Dispatch independently runnable projects fairly; a shared
      // mutable resource may be held by only one running task at a time.
      const scheduled: SchedulableTask[] = all
        .filter(task => !this.retryBackoffTimers.has(task.id))
        .map((task, sequence) => {
        const explicitLocks = [...task.description.matchAll(/\[nexus-lock:([a-zA-Z0-9:_.\/-]{1,120})\]/g)]
          .map((match) => match[1]!)
        const mainCheckoutLock =
          task.role === 'implementation' && task.description.includes(NO_ISOLATE_MARKER)
            ? ['git:main:' + (task.cwd ?? 'unknown')]
            : []
        return {
          id: task.id,
          status: task.status === 'pending' && task.needsApproval ? 'awaiting_approval' : task.status,
          dependsOn: task.dependsOn,
          projectId: task.workspaceProjectId,
          provider: task.agentKind,
          resourceKeys: [...new Set([...explicitLocks, ...mainCheckoutLock])],
          sequence,
        }
      })
      const decision = selectDispatchBatch(scheduled, {
        maxConcurrent: this.policies.maxConcurrent,
        lastProjectId: this.lastScheduledProject,
        stopped: this.stopped,
      })
      this.lastScheduledProject = decision.lastProjectId
      for (const id of decision.selectedIds) {
        const task = byId.get(id)!
        await this.patchTask(task.id, { status: 'ready' })
        await this.launch(task)
      }
    } finally {
      this.scheduling = false
      if (this.rerunScheduling) {
        this.rerunScheduling = false
        queueMicrotask(() => void this.tick())
      }
    }
  }

  /** Cancel every transitive dependent of a rejected task (unless already finished). */
  private async cancelDependentsOfRejected(all: TaskRecord[]): Promise<void> {
    const rejected = all.filter((t) => t.status === 'rejected').map((t) => t.id)
    if (rejected.length === 0) return
    const byId = new Map(all.map((t) => [t.id, t]))
    const children = new Map<string, string[]>()
    for (const t of all) {
      for (const d of t.dependsOn) children.set(d, [...(children.get(d) ?? []), t.id])
    }
    const queue = [...rejected]
    const doomed = new Set<string>()
    while (queue.length) {
      const id = queue.pop()!
      for (const child of children.get(id) ?? []) {
        if (!doomed.has(child)) {
          doomed.add(child)
          queue.push(child)
        }
      }
    }
    for (const id of doomed) {
      const t = byId.get(id)
      if (!t || !['pending', 'ready', 'awaiting_approval'].includes(t.status)) continue
      await this.addEvent(id, 'status', 'a task this depends on was rejected — auto-cancelled (rejected work is not a satisfied dependency)')
      await this.patchTask(id, { status: 'cancelled', finishedAt: new Date().toISOString() })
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

    if (role.sandbox === 'workspace-write' && !task.description.includes(NO_ISOLATE_MARKER)) {
      const isRepo = await isGitRepo(cwd)
      if (isRepo) {
        if (isNexusWorktreePath(cwd)) {
          // fix-round task (or retry) already pointing at the chain's
          // worktree — reuse it so the fix lands on the same branch
          worktree = cwd
          await this.addEvent(task.id, 'status', `reusing chain worktree ${cwd}`)
        } else {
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
    } else if (task.role === 'qa') {
      // QA must validate the changes where they live: run in the
      // implementation's worktree, not the main checkout
      const inherited = await this.inheritedWorktree(task)
      if (inherited) {
        cwd = inherited
        worktree = inherited
        await this.addEvent(task.id, 'status', `QA runs inside the implementation worktree ${inherited}`)
      }
    }

    let agentKind: string
    try {
      agentKind = await this.pickAgent(task.role)
    } catch (e) {
      await this.patchTask(task.id, { status: 'failed', errorText: String(e), finishedAt: new Date().toISOString() })
      return
    }

    // Dependency handoff: compact summaries of dependency results + verdicts
    const depRecords = (await Promise.all(task.dependsOn.map((id) => this.getTask(id)))).filter(
      (t): t is TaskRecord => t !== null,
    )
    const handoff = buildHandoffSection(depRecords)
    if (handoff) {
      await this.addEvent(task.id, 'note', `handoff injected from ${depRecords.length} dependency result(s) (${handoff.length} chars)`)
    }

    // Session resume: continue the previous CLI conversation on retry or continuation
    let taskPrompt = task.prompt
    if (task.sessionId) {
      const checkpoint = await this.buildResumeCheckpoint(task)
      if (checkpoint) taskPrompt += `\n\n--- RESUME CHECKPOINT (attempt ${task.attempt + 1}; session ${task.sessionId}) ---\n${checkpoint}`
      await this.addEvent(task.id, 'status', `resuming agent session ${task.sessionId} (attempt ${task.attempt + 1})`)
    }

    await this.patchTask(task.id, {
      status: 'running',
      startedAt: new Date().toISOString(),
      agentKind,
      cwd,
      worktree: worktree ?? null,
    })
    await this.addEvent(task.id, 'status', `dispatched to ${agentKind} (${role.title})${worktree ? ' [worktree]' : ''}`)

    const { registry, knowledge } = this.deps
    const prompt = buildTaskPrompt(task.role, taskPrompt, knowledge?.contextPreamble(), knowledge?.rolePrompt?.(task.role), {
      handoff,
      acceptanceCriteria: task.acceptanceCriteria,
    })
    // Register BEFORE run(): an adapter may finish before its start promise
    // resolves. A late listener would leave the task permanently 'running'.
    const detachFinish = this.awaitFinish(task.id)
    try {
      await registry.run(agentKind, task.id, {
        prompt,
        cwd,
        images: [],
        timeoutMs: this.policies.timeoutMs[task.role],
        extraArgs: knowledge?.agentArgs(agentKind) ?? [],
        sandbox: role.sandbox,
        resumeSessionId: task.sessionId,
      })
      // Completion is handled by the already-installed 'finished' listener.
    } catch (e) {
      detachFinish()
      await this.patchTask(task.id, { status: 'failed', errorText: String(e), finishedAt: new Date().toISOString() })
      await this.tick()
    }
  }

  /** Nearest finished dependency that owns a worktree (implementation chain). */
  private async inheritedWorktree(task: TaskRecord): Promise<string | undefined> {
    for (const depId of task.dependsOn) {
      const dep = await this.getTask(depId)
      if (dep?.worktree) return dep.worktree
    }
    return undefined
  }

  /** Compact context summary handed back to a resumed agent session. */
  private async buildResumeCheckpoint(task: TaskRecord): Promise<string> {
    const parts: string[] = []
    if (task.resultText) parts.push(`Prior output (truncated):\n${task.resultText.slice(0, 1200)}`)
    const logs = await this.agentLog(task.id)
    const lastAssistant = [...logs].reverse().find((l) => l.type === 'assistant')
    if (lastAssistant && 'text' in lastAssistant && lastAssistant.text) {
      parts.push(`Last agent message (truncated):\n${lastAssistant.text.slice(0, 1200)}`)
    }
    if (task.errorText) parts.push(`Previous dispatch ended with: ${task.errorText.slice(0, 300)}`)

    // If this is a continuation of prior tasks, include parent dependency results
    if (parts.length === 0 && task.dependsOn.length > 0) {
      for (const depId of task.dependsOn) {
        const dep = await this.getTask(depId)
        if (dep?.resultText) {
          parts.push(`Prior task "${dep.title}" result:\n${dep.resultText.slice(0, 1200)}`)
        }
      }
    }
    return parts.join('\n\n')
  }

  private awaitFinish(taskId: string): () => void {
    const handler = async (payload: { taskId: string; ev: AgentEvent }) => {
      if (payload.taskId !== taskId || payload.ev.type !== 'finished') return
      this.deps.registry.off('agent-event', handler)
      const fin = payload.ev
      const current = await this.getTask(taskId)
      if (!current || current.status === 'cancelled') return

      const exitNote = `agent exited with code ${fin.exitCode}`
      if (!fin.ok) {
        // transient failures (rate limits, network) are retried with backoff
        const logs = await this.agentLog(taskId)
        const lastErr = [...logs].reverse().find((l) => l.type === 'error')
        const errText = [lastErr && 'message' in lastErr ? lastErr.message : '', fin.resultText ?? '', exitNote]
          .filter(Boolean)
          .join(' | ')
        if (current.attempt < this.policies.maxTransientRetries && isTransientError(this.policies, errText)) {
          const attempt = current.attempt + 1
          const delay = Math.min(this.policies.retryBackoffMs * 2 ** (attempt - 1), 5 * 60_000)
          await this.addEvent(taskId, 'status', `transient failure — automatic retry #${attempt} in ${Math.round(delay / 1000)}s`)
          // Register the hold BEFORE exposing 'ready' to UI listeners that
          // may call tick(). Otherwise an unrelated completion ignores backoff.
          const timer = setTimeout(() => {
            if (this.retryBackoffTimers.get(taskId) !== timer) return
            this.retryBackoffTimers.delete(taskId)
            void this.tick()
          }, delay)
          this.retryBackoffTimers.set(taskId, timer)
          await this.patchTask(taskId, { status: 'ready', attempt, errorText: errText })
          return
        }
      }

      await this.patchTask(taskId, {
        status: fin.ok ? 'done' : 'failed',
        resultText: fin.resultText ?? null,
        diff: fin.diff ?? null,
        errorText: fin.ok ? null : (fin.resultText ?? exitNote),
        finishedAt: new Date().toISOString(),
      })

      if (fin.ok && current.role === 'qa') {
        await this.settleQaVerdict({ ...(await this.getTask(taskId))! })
      }

      this.emit('task-finished', { taskId, ok: fin.ok })
      this.emit('notify', {
        kind: 'agent_task_done',
        title: fin.ok ? 'Agent task completed' : 'Agent task failed',
        body: (await this.getTask(taskId))?.title ?? taskId,
      })
      await this.tick() // dependents may now be eligible
    }
    this.deps.registry.on('agent-event', handler)
    return () => this.deps.registry.off('agent-event', handler)
  }

  /**
   * Parse and persist the structured QA verdict. FAIL spawns a bounded fix
   * round (re-implementation with the failure list + fresh QA); once the
   * round budget is exhausted, escalate to a human. PASS marks the chain
   * merge-ready.
   */
  private async settleQaVerdict(qa: TaskRecord): Promise<void> {
    const verdict: QaVerdict =
      extractQaVerdict(qa.resultText ?? '') ??
      { verdict: 'FAIL', passed: [], failed: ['QA output contained no verdict JSON block'], repro: [] }
    await this.patchTask(qa.id, { verdict })
    await this.addEvent(qa.id, 'note', `QA verdict: ${verdict.verdict}${verdict.failed.length ? ` — failed: ${verdict.failed.join('; ')}` : ''}`)

    if (verdict.verdict === 'PASS') {
      this.emit('merge-ready', { qaTaskId: qa.id })
      return
    }
    await this.spawnFixRound(qa, verdict)
  }

  private async spawnFixRound(qa: TaskRecord, verdict: QaVerdict): Promise<void> {
    const implId = qa.dependsOn[0]
    const impl = implId ? await this.getTask(implId) : null
    if (!impl) return
    const baseTitle = impl.title
      .replace(/\s+\(fix round \d+\)$/, '')
      .replace(/^\[Implement\]\s+/, '')
    const rootId = impl.description.startsWith(FIX_ROUND_MARKER) ? impl.description.slice(FIX_ROUND_MARKER.length) : impl.id
    const all = await this.listTasks()
    const rounds = all.filter((t) => t.description === FIX_ROUND_MARKER + rootId).length
    if (rounds >= this.policies.maxQaIterations) {
      await this.addEvent(qa.id, 'note', `QA FAIL after ${rounds} fix round(s) — escalating to a human`)
      this.emit('notify', {
        kind: 'agent_task_escalation',
        title: 'QA fix loop exhausted — human review needed',
        body: `${baseTitle}: ${verdict.failed.join('; ') || 'QA FAIL'}`,
      })
      return
    }
    const failureList = [
      ...verdict.failed.map((f) => `- ${f}`),
      ...verdict.repro.map((r) => `- repro: ${r}`),
    ].join('\n')
    const fix = await this.createTask({
      title: `[Implement] ${baseTitle} (fix round ${rounds + 1})`,
      role: 'implementation',
      projectId: impl.workspaceProjectId,
      // reuse the chain's worktree: fixes must land on the same branch
      cwd: impl.worktree ?? impl.cwd,
      dependsOn: [qa.id],
      needsApproval: false,
      acceptanceCriteria: impl.acceptanceCriteria,
      description: FIX_ROUND_MARKER + rootId,
      prompt: [
        `A previous implementation attempt for "${baseTitle}" FAILED QA (round ${rounds + 1} of ${this.policies.maxQaIterations}).`,
        '',
        'QA failures to fix:',
        failureList || `- QA verdict: FAIL (no details)`,
        '',
        'Original instructions:',
        impl.prompt,
        '',
        'Keep what already works; change only what is needed to fix the failures. Same constraints as before: minimal diff, no unrelated refactors.',
      ].join('\n'),
    })
    await this.createTask({
      title: `[QA] ${baseTitle} (fix round ${rounds + 1})`,
      role: 'qa',
      projectId: impl.workspaceProjectId,
      cwd: qa.cwd,
      dependsOn: [fix.id],
      needsApproval: false,
      acceptanceCriteria: impl.acceptanceCriteria,
      prompt: [
        `Re-validate fix round ${rounds + 1} for "${baseTitle}".`,
        verdict.failed.length ? `Previous QA failures: ${verdict.failed.join('; ')}` : '',
        'Review the current diff in this worktree, run available tests, and check every acceptance criterion.',
        'End with the verdict json block.',
      ]
        .filter(Boolean)
        .join('\n'),
    })
    await this.addEvent(qa.id, 'note', `spawned fix round ${rounds + 1} (task ${fix.id})`)
    await this.tick()
  }

  /* ---------------- merge flow (QA PASS → human approval → merge) ---------------- */

  /** Implementation tasks whose QA chain returned PASS and can be merged. */
  async mergeCandidates(): Promise<TaskRecord[]> {
    const all = await this.listTasks()
    const byId = new Map(all.map((t) => [t.id, t]))
    const out: TaskRecord[] = []
    for (const qa of all) {
      if (qa.role !== 'qa' || qa.status !== 'done' || qa.verdict?.verdict !== 'PASS') continue
      for (const depId of qa.dependsOn) {
        const impl = byId.get(depId)
        if (impl && impl.role === 'implementation' && impl.status === 'done' && impl.worktree && !out.some((t) => t.id === impl.id)) {
          out.push(impl)
        }
      }
    }
    return out
  }

  /**
   * Merge a QA-approved implementation worktree back into the main checkout.
   * The worktree's (uncommitted) changes are committed to its branch first —
   * agents leave working-tree edits, and merging a branch without commits is
   * a no-op. Merge conflicts abort cleanly and become a new (human-approved)
   * agent task.
   */
  async merge(taskId: string): Promise<{ merged: boolean; message: string }> {
    const impl = await this.getTask(taskId)
    if (!impl) throw new Error(`unknown task ${taskId}`)
    if (impl.role !== 'implementation' || impl.status !== 'done') {
      throw new Error('merge blocked: only completed implementation tasks can be merged')
    }
    if (!impl.worktree) throw new Error('task has no worktree to merge')
    // The UI's mergeCandidates list is advisory. Recheck it at the write
    // boundary: stale UI state or direct IPC must never bypass QA PASS.
    const allowed = (await this.mergeCandidates()).some(candidate => candidate.id === taskId)
    if (!allowed) throw new Error('merge blocked: completed QA PASS is required for this implementation')

    const add = await execCapture('git', ['add', '-A'], { cwd: impl.worktree, timeoutMs: 30_000 })
    if (add.failed) {
      await this.addEvent(taskId, 'status', 'merge blocked: staging worktree changes failed')
      return { merged: false, message: 'could not stage worktree changes' }
    }
    // A clean worktree is valid (the agent may have committed its work).
    // Commit only when there are staged changes, and never ignore git errors.
    const staged = await execCapture('git', ['diff', '--cached', '--quiet'], { cwd: impl.worktree, timeoutMs: 30_000 })
    if (staged.code !== 0 && staged.code !== 1) {
      await this.addEvent(taskId, 'status', 'merge blocked: could not inspect staged changes')
      return { merged: false, message: 'could not inspect staged worktree changes' }
    }
    if (staged.code === 1) {
      const commit = await execCapture('git', ['commit', '-m', `NEXUS task ${taskId}: implementation work`], { cwd: impl.worktree, timeoutMs: 30_000 })
      if (commit.failed) {
        await this.addEvent(taskId, 'status', 'merge blocked: could not commit staged changes')
        return { merged: false, message: 'could not commit staged worktree changes' }
      }
    }
    const res = await mergeWorktreeByPath(impl.worktree)
    await this.addEvent(taskId, 'status', res.merged ? `merged into main checkout (${res.message})` : `merge failed: ${res.message}`)
    if (!res.merged) {
      const repoRoot = await gitToplevel(impl.worktree)
      await this.createTask({
        title: `[Implement] Resolve merge conflicts for "${impl.title}"`,
        role: 'implementation',
        projectId: impl.workspaceProjectId,
        cwd: repoRoot,
        needsApproval: true,
        description: NO_ISOLATE_MARKER,
        prompt: [
          `The merge of the NEXUS worktree branch for task "${impl.title}" into the current branch failed:`,
          '',
          res.message,
          '',
          'Re-attempt the merge (git merge <branch>), resolve the conflicts preserving BOTH sides\' intent, run the relevant tests and commit. This task runs directly on the main checkout — be surgical.',
        ].join('\n'),
      })
    }
    return res
  }

  /* ---------------- orchestrator agent: request → plan ---------------- */

  /**
   * Decompose a free-form request into a task DAG using the orchestrator-role
   * agent. The plan is validated (schema + dependency indices) and created as
   * PENDING tasks for the user to review — nothing runs until tick().
   */
  async planFromRequest(input: {
    request: string
    projectRoot: string
    projectId?: string
  }): Promise<{ tasks: TaskRecord[]; raw: string }> {
    const agentKind = await this.pickAgent('orchestrator')
    const id = randomUUID()
    // planFromRequest dispatches directly through the registry, unlike normal
    // tasks which pass through buildTaskPrompt(). Without this contract the CLI
    // sees only the user request and can return a plausible but invalid
    // {goal, constraints, ...} object instead of the required {tasks: [...]} DAG.
    const prompt = [
      ROLE_SPECS.orchestrator.systemPrompt,
      '',
      '--- USER REQUEST ---',
      input.request,
      '',
      'Plan the task DAG now. Return only the required fenced JSON task plan.',
    ].join('\n')
    // Register before run(): a fast adapter may emit finished synchronously.
    // Always detach the listener, including CLI launch failure or missing
    // completion, or each retry leaves another permanent listener behind.
    const onFinish = (payload: { taskId: string; ev: AgentEvent }) => {
      if (payload.taskId === id && payload.ev.type === 'finished') resolveFinished(payload.ev)
    }
    let resolveFinished!: (ev: AgentEvent) => void
    const finished = new Promise<AgentEvent>((resolve) => { resolveFinished = resolve })
    this.deps.registry.on('agent-event', onFinish)
    let finishTimer: ReturnType<typeof setTimeout> | undefined
    let launched = false
    let fin: AgentEvent
    try {
      await this.deps.registry.run(agentKind, id, {
        prompt,
        cwd: input.projectRoot,
        images: [],
        timeoutMs: this.policies.timeoutMs.orchestrator,
        extraArgs: this.deps.knowledge?.agentArgs(agentKind) ?? [],
        sandbox: 'read-only',
      })
      launched = true
      // The CLI adapter normally emits finished on close. A crashed or buggy
      // adapter must not leave the UI's Plan button waiting indefinitely.
      fin = await Promise.race([
        finished,
        new Promise<never>((_, reject) => {
          finishTimer = setTimeout(
            () => reject(new Error('planner completion deadline exceeded')),
            this.policies.timeoutMs.orchestrator + 1000,
          )
        }),
      ])
    } catch {
      await this.deps.registry.cancel(id).catch(() => undefined)
      // Avoid displaying raw provider errors; some echo prompt text or tokens.
      throw new Error(launched
        ? 'Planner agent did not report completion before its deadline. Check local CLI logs; no tasks were created.'
        : 'Planner CLI failed to start. Check the selected CLI and authentication; no tasks were created.')
    } finally {
      if (finishTimer) clearTimeout(finishTimer)
      this.deps.registry.off('agent-event', onFinish)
    }
    if (fin.type !== 'finished') throw new Error(`planner agent did not finish (${fin.type})`)
    const raw = fin.resultText ?? ''
    const plan = extractTaskPlan(raw)
    if (!plan || plan.tasks.length === 0) {
      throw new Error(`orchestrator produced no valid plan JSON. Output was: ${raw.slice(0, 500)}`)
    }
    // Validate the WHOLE plan before the first database write. A malformed
    // dependency on the last worker must not leave earlier workers orphaned.
    const planError = validatePlanDependencies(plan)
    if (planError) throw new Error(`orchestrator plan rejected: ${planError}`)

    const created: TaskRecord[] = []
    const ids: string[] = []
    for (let i = 0; i < plan.tasks.length; i++) {
      const spec = plan.tasks[i]!
      const badDep = spec.dependsOn.find((d) => d < 0 || d >= i)
      if (badDep !== undefined) throw new Error(`plan task ${i} has invalid dependsOn index ${badDep} (must reference an earlier task)`)
      const rec = await this.createTask({
        title: spec.title,
        role: spec.role,
        description: 'nexus-plan',
        prompt: spec.prompt,
        acceptanceCriteria: spec.acceptanceCriteria,
        projectId: input.projectId,
        cwd: input.projectRoot,
        dependsOn: spec.dependsOn.map((d) => ids[d]!),
        needsApproval: spec.needsApproval,
      })
      ids.push(rec.id)
      created.push(rec)
    }
    // no tick() — the plan is shown to the user first; the UI runs it
    return { tasks: created, raw }
  }

  /**
   * Flagship closed-loop investigation: funnel drop → research →
   * implementation (worktree) → QA (in the same worktree, structured verdict,
   * automatic fix rounds). Returns the three linked task records.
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
      acceptanceCriteria: [
        'Every claim cites a file path (and line reference where possible).',
        'Confirmed defects are separated from statistical hypotheses.',
      ],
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
      acceptanceCriteria: [
        'The diff touches only the diagnosed cause — no unrelated refactors.',
        'Instance references, services and data flows are preserved.',
      ],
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
      acceptanceCriteria: implementation.acceptanceCriteria,
      prompt: [
        `Validate the fix for the "${input.eventId}" drop-off implemented by the previous task.`,
        'Review the diff, check regressions around the touched code, run available tests.',
        'Verdict: PASS or FAIL with evidence — end with the verdict json block.',
      ].join('\n'),
    })

    await this.tick()
    return { research, implementation, qa }
  }

  worktreePathFor(projectRoot: string, taskId: string): string {
    return worktreePath(projectRoot, taskId)
  }
}
