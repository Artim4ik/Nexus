import { describe, expect, it } from 'vitest'
import { planExecutionWaves, validatePlanDependencies, type TaskPlan } from '../src/orchestration'

function t(title: string, role: 'research' | 'implementation' | 'qa', dependsOn: number[] = []) {
  return { title, role, prompt: title, dependsOn, acceptanceCriteria: ['verified outcome'], needsApproval: false }
}

describe('NEXUS harness v2 adaptive orchestration', () => {
  it('fans out independent workers and joins their results in a final QA wave', () => {
    const tasks = Array.from({ length: 50 }, (_, i) => t('Research ' + i, 'research'))
    tasks.push(t('Integration', 'implementation', Array.from({ length: 50 }, (_, i) => i)))
    tasks.push(t('Independent QA', 'qa', [50]))
    const plan: TaskPlan = { tasks }
    expect(validatePlanDependencies(plan)).toBeNull()
    expect(planExecutionWaves(plan)).toEqual([
      Array.from({ length: 50 }, (_, i) => i),
      [50],
      [51],
    ])
  })

  it('does not impose a fixed cap on the number of logical subagents', () => {
    const plan: TaskPlan = { tasks: Array.from({ length: 200 }, (_, i) => t('Worker ' + i, 'research')) }
    expect(validatePlanDependencies(plan)).toBeNull()
    expect(planExecutionWaves(plan)[0]).toHaveLength(200)
  })

  it('rejects a bad dependency near the END before any job records are created', () => {
    const plan: TaskPlan = { tasks: [t('Research','research'), t('Implementation','implementation',[0]), t('QA','qa',[3])] }
    expect(validatePlanDependencies(plan)).toMatch(/task 2.*invalid dependsOn/)
    expect(() => planExecutionWaves(plan)).toThrow(/invalid dependsOn/)
  })

  it('rejects duplicate dependencies and measurable-criteria omissions', () => {
    const duplicate: TaskPlan = { tasks: [t('Start','research'),t('End','qa',[0,0])] }
    expect(validatePlanDependencies(duplicate)).toMatch(/repeats dependency/)
    const noCriteria: TaskPlan = { tasks: [{ ...t('Incomplete','research'), acceptanceCriteria: [] }] }
    expect(validatePlanDependencies(noCriteria)).toMatch(/acceptance criteria/)
  })

  it('supports deeply nested sequential dependencies without exceeding the stack', () => {
    const plan: TaskPlan = {tasks: Array.from({length:200},(_,i) => t('Worker '+i,'implementation',i?[i-1]:[]))}
    const waves = planExecutionWaves(plan)
    expect(waves).toHaveLength(200)
    expect(waves[199]).toEqual([199])
  })
})
