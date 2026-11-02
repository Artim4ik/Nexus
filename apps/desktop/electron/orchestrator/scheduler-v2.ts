/**
 * Harness V2: pure, deterministic scheduling for arbitrary-size logical DAGs.
 * One call chooses a launch batch; it does not spawn processes or mutate tasks.
 * Running tasks reserve exclusive resource keys until their status changes.
 */
import type { TaskStatus } from '@nexus/shared'

export interface SchedulableTask {
  id: string
  status: TaskStatus
  dependsOn: readonly string[]
  /** Stable project identifier. Undefined groups tasks in the local project. */
  projectId?: string
  /** Provider or adapter ID, e.g. 'claude-code' / 'codex'. */
  provider?: string
  /** Shared mutable resources ('blender:scene', 'file:...') require exclusive access. */
  resourceKeys?: readonly string[]
  /** Higher priority runs first within the same project. */
  priority?: number
  /** Stable FIFO ordering within a priority level. */
  sequence?: number
}
export type BlockReason =
  | 'inactive' | 'dependency' | 'resource_locked' | 'provider_at_capacity' | 'global_at_capacity'

export interface SchedulerOptions {
  maxConcurrent: number
  /** Provider-specific in-flight limits; absent provider means no extra limit. */
  providerLimits?: Readonly<Record<string, number>>
  stopped?: boolean
  /** Last project dispatched in the preceding batch; improves multi-tick fairness. */
  lastProjectId?: string
}
export interface DispatchDecision {
  selectedIds: string[]
  blocked: Array<{id:string; reason:BlockReason}>
  runningCount: number
  freeSlots: number
  lastProjectId?: string
}

function checkedCapacity(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(label + ' must be a nonnegative safe integer')
  }
  return value
}
function uniqueKeys(t: SchedulableTask): string[] {
  return [...new Set((t.resourceKeys ?? []).filter(Boolean))]
}
function providerOf(t: SchedulableTask): string {
  return t.provider || 'default'
}
function projectOf(t: SchedulableTask): string {
  return t.projectId || 'local'
}

export function selectDispatchBatch(
  tasks: readonly SchedulableTask[],
  options: SchedulerOptions,
): DispatchDecision {
  const maxConcurrent = checkedCapacity(options.maxConcurrent, 'maxConcurrent')
  for (const [provider, capacity] of Object.entries(options.providerLimits ?? {})) {
    checkedCapacity(capacity, 'provider limit for ' + provider)
  }
  const byId = new Map<string, SchedulableTask>()
  for (const task of tasks) {
    if (!task.id || byId.has(task.id)) throw new Error('Missing or duplicate task id: ' + task.id)
    byId.set(task.id, task)
  }
  const running = tasks.filter((t) => t.status === 'running')
  const locked = new Set<string>(running.flatMap(uniqueKeys))
  const providerRunning = new Map<string, number>()
  for (const task of running) {
    const p = providerOf(task)
    providerRunning.set(p, (providerRunning.get(p) ?? 0) + 1)
  }
  const available = Math.max(0, maxConcurrent - running.length)
  const blocked = new Map<string, BlockReason>()
  const eligible: SchedulableTask[] = []
  for (const task of tasks) {
    if (task.status !== 'pending' && task.status !== 'ready') {
      blocked.set(task.id, 'inactive')
      continue
    }
    if (task.dependsOn.some((id) => byId.get(id)?.status !== 'done')) {
      blocked.set(task.id, 'dependency')
      continue
    }
    eligible.push(task)
  }

  const projects = new Map<string, SchedulableTask[]>()
  for (const task of eligible) {
    const project = projectOf(task)
    const queue = projects.get(project) ?? []
    queue.push(task)
    projects.set(project, queue)
  }
  for (const queue of projects.values()) {
    queue.sort((a, b) =>
      (b.priority ?? 0) - (a.priority ?? 0) ||
      (a.sequence ?? 0) - (b.sequence ?? 0) ||
      a.id.localeCompare(b.id))
  }
  const projectIds = [...projects.keys()].sort()
  const previous = options.lastProjectId
  const previousIndex = previous ? projectIds.indexOf(previous) : -1
  const rotated = previousIndex < 0
    ? projectIds
    : [...projectIds.slice(previousIndex + 1), ...projectIds.slice(0, previousIndex + 1)]

  const selectedIds: string[] = []
  let lastProjectId = previous
  if (!options.stopped && available > 0) {
    // Round-robin one job per project per pass; no project can monopolize
    // the pool while another has a runnable task.
    let progress = true
    while (selectedIds.length < available && progress) {
      progress = false
      for (const project of rotated) {
        if (selectedIds.length >= available) break
        const queue = projects.get(project)!
        for (let index = 0; index < queue.length; index++) {
          const task = queue[index]!
          const provider = providerOf(task)
          const maxProvider = options.providerLimits?.[provider]
          if (maxProvider !== undefined && (providerRunning.get(provider) ?? 0) >= maxProvider) {
            blocked.set(task.id, 'provider_at_capacity')
            continue
          }
          if (uniqueKeys(task).some((k) => locked.has(k))) {
            blocked.set(task.id, 'resource_locked')
            continue
          }
          queue.splice(index, 1)
          selectedIds.push(task.id)
          providerRunning.set(provider, (providerRunning.get(provider) ?? 0) + 1)
          for (const key of uniqueKeys(task)) locked.add(key)
          blocked.delete(task.id)
          lastProjectId = project
          progress = true
          break
        }
      }
    }
  }
  for (const task of eligible) {
    if (!selectedIds.includes(task.id) && !blocked.has(task.id)) {
      blocked.set(task.id, 'global_at_capacity')
    }
  }
  return {
    selectedIds,
    blocked: [...blocked].map(([id, reason]) => ({id, reason})),
    runningCount: running.length,
    freeSlots: Math.max(0, available - selectedIds.length),
    lastProjectId,
  }
}
