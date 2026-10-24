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
  cwd: z.string().optional(),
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
    return t.dependsOn.every((dep) => {
      const d = byId.get(dep)
      return d && (d.status === 'done' || d.status === 'rejected')
    })
  })
}
