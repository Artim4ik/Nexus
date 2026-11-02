/**
 * Multi-agent orchestration model.
 *
 * GLM acts as orchestrator: it decomposes work into tasks, assigns them to
 * specialized subagent *processes* (real agent sessions with role prompts),
 * tracks dependencies, gates destructive steps behind human approval and
 * consolidates results.
 */
import { z } from 'zod'

export const SubagentRole = z.enum(['research', 'implementation', 'qa', 'orchestrator'])
export type SubagentRole = z.infer<typeof SubagentRole>

export const TaskStatus = z.enum([
  'pending', // created, dependencies not yet met
  'ready', // dependencies done, waiting for agent slot / approval to start
  'awaiting_approval', // paused at a human gate
  'running',
  'done',
  'failed',
  'cancelled',
  'rejected', // human rejected the gate outcome
])
export type TaskStatus = z.infer<typeof TaskStatus>

/** Structured QA verdict — QA agents must emit this JSON block in their output. */
export const QaVerdict = z.object({
  verdict: z.enum(['PASS', 'FAIL']),
  passed: z.array(z.string()).default([]),
  failed: z.array(z.string()).default([]),
  /** concrete reproduction steps for every failed item */
  repro: z.array(z.string()).default([]),
})
export type QaVerdict = z.infer<typeof QaVerdict>

export const TaskRecord = z.object({
  id: z.string(),
  workspaceProjectId: z.string().optional(),
  title: z.string(),
  description: z.string().default(''),
  role: SubagentRole,
  status: TaskStatus,
  /** task ids that must be done before this can run */
  dependsOn: z.array(z.string()).default([]),
  /** true → require human approval before leaving 'ready' */
  needsApproval: z.boolean().default(false),
  prompt: z.string().default(''),
  /** task contract: measurable conditions the result must satisfy (shown to the agent and QA) */
  acceptanceCriteria: z.array(z.string()).default([]),
  cwd: z.string().optional(),
  /** git worktree the task runs in (implementation/QA chain), when isolated */
  worktree: z.string().optional(),
  /** agent CLI session id (persisted for `--resume` after crash/retry) */
  sessionId: z.string().optional(),
  /** dispatch attempt counter (transient retries + QA feedback iterations) */
  attempt: z.number().int().default(0),
  /** structured QA verdict, parsed from the QA agent's output */
  verdict: QaVerdict.optional(),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  agentKind: z.string().optional(),
  resultText: z.string().optional(),
  diff: z.string().optional(),
  errorText: z.string().optional(),
  /** log line ids (stored separately) */
  logIds: z.array(z.string()).default([]),
})
export type TaskRecord = z.infer<typeof TaskRecord>

/**
 * Extract a QaVerdict from free-form agent output: tries fenced ```json
 * blocks and raw {...} objects (last match wins), tolerates surrounding
 * prose. Returns null when no valid verdict object is present.
 */
export function extractQaVerdict(text: string): QaVerdict | null {
  for (const raw of jsonCandidates(text).reverse()) {
    try {
      const parsed = QaVerdict.safeParse(JSON.parse(raw))
      if (parsed.success) return parsed.data
    } catch {
      /* not JSON — try the next candidate */
    }
  }
  return null
}

/** Fenced ```json blocks plus bare {...} fragments, in document order. */
function jsonCandidates(text: string): string[] {
  const candidates: string[] = []
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) candidates.push(m[1] ?? '')
  const stripped = text.replace(/```(?:json)?[\s\S]*?```/g, '\n')
  for (const m of stripped.matchAll(/\{[^{}]*\}/g)) candidates.push(m[0])
  return candidates
}

/** One planned task produced by the orchestrator agent (0-based dep indices). */
export const TaskPlanSpec = z.object({
  title: z.string().min(1),
  role: SubagentRole,
  prompt: z.string().min(1),
  dependsOn: z.array(z.number().int()).default([]),
  acceptanceCriteria: z.array(z.string()).default([]),
  needsApproval: z.boolean().default(false),
})
export type TaskPlanSpec = z.infer<typeof TaskPlanSpec>

export const TaskPlan = z.object({ tasks: z.array(TaskPlanSpec).min(1) })
export type TaskPlan = z.infer<typeof TaskPlan>

/**
 * Validate the ENTIRE zero-based planned DAG BEFORE the orchestrator persists
 * any tasks. Prevents a malformed late dependency from leaving a partially
 * created job graph behind.
 *
 * No arbitrary task-count cap: each plan may contain as many logical workers
 * as required. Runtime concurrency is separately governed by local resources.
 */
export function validatePlanDependencies(plan: TaskPlan): string | null {
  for (let i = 0; i < plan.tasks.length; i++) {
    const task = plan.tasks[i]!
    const seen = new Set<number>()
    for (const dep of task.dependsOn) {
      if (dep < 0 || dep >= i) {
        return `plan task ${i} has invalid dependsOn index ${dep} (must reference an earlier task)`
      }
      if (seen.has(dep)) return `plan task ${i} repeats dependency ${dep}`
      seen.add(dep)
    }
    if (task.acceptanceCriteria.length === 0) {
      return `plan task ${i} has no measurable acceptance criteria`
    }
  }
  return null
}

/**
 * Parallel waves of indices ordered by dependencies. A wave has no dependency
 * on another task in that same wave, so the runtime can fan out safely when
 * project/worktree locks permit it.
 */
export function planExecutionWaves(plan: TaskPlan): number[][] {
  const problem = validatePlanDependencies(plan)
  if (problem) throw new Error(problem)
  const depth: number[] = []
  const waves: number[][] = []
  for (let i = 0; i < plan.tasks.length; i++) {
    const deps = plan.tasks[i]!.dependsOn
    const level = deps.length ? Math.max(...deps.map((d) => depth[d]!)) + 1 : 0
    depth.push(level)
    if (!waves[level]) waves[level] = []
    waves[level]!.push(i)
  }
  return waves
}

/** Extract a TaskPlan from the orchestrator agent's free-form output. */
export function extractTaskPlan(text: string): TaskPlan | null {
  for (const raw of jsonCandidates(text).reverse()) {
    try {
      const parsed = TaskPlan.safeParse(JSON.parse(raw))
      if (parsed.success) return parsed.data
    } catch {
      /* not JSON — try the next candidate */
    }
  }
  return null
}

export const TaskEvent = z.object({
  id: z.string(),
  taskId: z.string(),
  ts: z.number().int(),
  kind: z.enum(['status', 'agent', 'approval', 'note']),
  text: z.string(),
})
export type TaskEvent = z.infer<typeof TaskEvent>

/** Validate a dependency graph: returns cycle error text or null. */
export function validateTaskGraph(tasks: TaskRecord[]): string | null {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const visiting = new Set<string>()
  const visited = new Set<string>()

  function visit(id: string, stack: string[]): boolean {
    if (visited.has(id)) return true
    if (visiting.has(id)) {
      const cycle = [...stack.slice(stack.indexOf(id)), id].join(' → ')
      return false
    }
    visiting.add(id)
    const task = byId.get(id)
    if (task) {
      for (const dep of task.dependsOn) {
        if (!byId.has(dep)) return false
        if (!visit(dep, [...stack, id])) return false
      }
    }
    visiting.delete(id)
    visited.add(id)
    return true
  }

  for (const t of tasks) {
    if (!visit(t.id, [])) {
      return `dependency cycle or missing dep involving task ${t.id}`
    }
  }
  return null
}

/** Tasks whose dependencies are all done and are eligible to start. */
export function readyTasks(tasks: TaskRecord[]): TaskRecord[] {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  return tasks.filter((t) => {
    if (t.status !== 'pending') return false
    return t.dependsOn.every((dep) => byId.get(dep)?.status === 'done')
  })
}
