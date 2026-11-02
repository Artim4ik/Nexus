import { describe, expect, it } from 'vitest'
import { selectDispatchBatch, type SchedulableTask } from '../electron/orchestrator/scheduler-v2'

function task(
  id: string,
  opts: Partial<SchedulableTask> = {},
): SchedulableTask {
  return { id, status: 'pending', dependsOn: [], projectId: 'alpha', ...opts }
}

describe('Harness V2 resource-aware scheduler', () => {
  it('represents 200 logical workers while respecting actual physical capacity', () => {
    const tasks = Array.from({length:200}, (_,i) => task('job-'+i, {sequence:i}))
    const batch = selectDispatchBatch(tasks, {maxConcurrent:4})
    expect(batch.selectedIds).toHaveLength(4)
    expect(batch.freeSlots).toBe(0)
    expect(batch.blocked.filter(b=>b.reason==='global_at_capacity')).toHaveLength(196)
  })
  it('does not dispatch a dependent task until its prerequisite succeeded', () => {
    const tasks = [
      task('research', {status:'running'}),
      task('implementation', {dependsOn:['research']}),
      task('qa', {dependsOn:['implementation']}),
      task('independent'),
    ]
    const batch = selectDispatchBatch(tasks, {maxConcurrent:3})
    expect(batch.selectedIds).toEqual(['independent'])
    expect(batch.blocked).toContainEqual({id:'implementation', reason:'dependency'})
    expect(batch.blocked).toContainEqual({id:'qa', reason:'dependency'})
  })
  it('prevents concurrent Blender writes and uses another independent slot', () => {
    const tasks = [
      task('scene-writer',{status:'running',resourceKeys:['blender:scene']}),
      task('other-scene-writer',{resourceKeys:['blender:scene'],sequence:1}),
      task('independent-tests',{resourceKeys:['test:unit'],sequence:2}),
    ]
    const batch=selectDispatchBatch(tasks,{maxConcurrent:3})
    expect(batch.selectedIds).toEqual(['independent-tests'])
    expect(batch.blocked).toContainEqual({id:'other-scene-writer',reason:'resource_locked'})
  })
  it('fairly selects one task per project before taking a second from a project', () => {
    const tasks=[
      task('a1',{sequence:1}),task('a2',{sequence:2}),
      task('a3',{sequence:3}),task('b1',{projectId:'beta',sequence:1}),
    ]
    const first=selectDispatchBatch(tasks,{maxConcurrent:2})
    expect(first.selectedIds).toEqual(['a1','b1'])
    const next=selectDispatchBatch([
      ...tasks.filter(t=>!first.selectedIds.includes(t.id)),
      task('a1',{status:'done'}), task('b1',{status:'done',projectId:'beta'})
    ],{maxConcurrent:1,lastProjectId:first.lastProjectId})
    expect(next.selectedIds).toEqual(['a2'])
  })
  it('respects provider capacity, including existing in-flight agents', () => {
    const tasks=[
      task('claude-live',{status:'running',provider:'claude'}),
      task('claude-next',{provider:'claude',sequence:1}),
      task('codex-next',{provider:'codex',sequence:2}),
    ]
    const result=selectDispatchBatch(tasks,{maxConcurrent:3,providerLimits:{claude:1,codex:2}})
    expect(result.selectedIds).toEqual(['codex-next'])
    expect(result.blocked).toContainEqual({id:'claude-next',reason:'provider_at_capacity'})
  })
  it('does not dispatch when stopped, and enforces zero capacity', () => {
    const tasks=[task('a'),task('b')]
    expect(selectDispatchBatch(tasks,{maxConcurrent:10,stopped:true}).selectedIds).toEqual([])
    expect(selectDispatchBatch(tasks,{maxConcurrent:0}).selectedIds).toEqual([])
    expect(selectDispatchBatch(tasks,{maxConcurrent:0}).freeSlots).toBe(0)
  })
  it('rejects nonsensical capacities and duplicate task identity', () => {
    expect(()=>selectDispatchBatch([],{maxConcurrent:-1})).toThrow('maxConcurrent')
    expect(()=>selectDispatchBatch([],{maxConcurrent:Infinity})).toThrow('maxConcurrent')
    expect(()=>selectDispatchBatch([],{maxConcurrent:1,providerLimits:{claude:-2}})).toThrow('provider')
    expect(()=>selectDispatchBatch([task('id'),task('id')],{maxConcurrent:2})).toThrow('duplicate')
  })
  it('considers approvals and failed prerequisites ineligible', () => {
    const tasks=[task('approval',{status:'awaiting_approval'}),task('failed',{status:'failed'}),
      task('child',{dependsOn:['failed']}),task('ready',{status:'ready'})]
    const r=selectDispatchBatch(tasks,{maxConcurrent:2})
    expect(r.selectedIds).toEqual(['ready'])
    expect(r.blocked).toContainEqual({id:'child',reason:'dependency'})
  })
  it('supports multiple resources per worker, including shared file locks', () => {
    const tasks=[task('implementation',{resourceKeys:['file:app.ts','git:main']}),
      task('review',{resourceKeys:['file:app.ts']}),
      task('documentation',{resourceKeys:['file:readme.md']})]
    const result=selectDispatchBatch(tasks,{maxConcurrent:3})
    expect(result.selectedIds).toEqual(['documentation','implementation'])
    expect(result.blocked).toContainEqual({id:'review',reason:'resource_locked'})
  })
})
