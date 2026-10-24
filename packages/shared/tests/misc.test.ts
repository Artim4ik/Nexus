import { describe, expect, it } from 'vitest'
import { validateTaskGraph, readyTasks } from '../src/orchestration.js'
import type { TaskRecord } from '../src/orchestration.js'
import { classifyEdit } from '../src/studio.js'
import { validateTree } from '../src/uigen.js'
import { extractWikilinks, buildBacklinks } from '../src/documents.js'
import { validateTimeline } from '../src/video.js'
import type { VideoAsset } from '../src/video.js'

function task(p: Partial<TaskRecord>): TaskRecord {
  return {
    id: 't',
    title: '',
    description: '',
    role: 'research',
    status: 'pending',
    dependsOn: [],
    needsApproval: false,
    prompt: '',
    createdAt: new Date().toISOString(),
    logIds: [],
    ...p,
  }
}

describe('task graph', () => {
  it('detects cycles', () => {
    const err = validateTaskGraph([
      task({ id: 'a', dependsOn: ['b'] }),
      task({ id: 'b', dependsOn: ['a'] }),
    ])
    expect(err).toMatch(/cycle/)
  })

  it('detects missing deps', () => {
    const err = validateTaskGraph([task({ id: 'a', dependsOn: ['ghost'] })])
    expect(err).toMatch(/cycle|missing/)
  })

  it('finds ready tasks', () => {
    const tasks = [
      task({ id: 'a' }),
      task({ id: 'b', dependsOn: ['a'] }),
      task({ id: 'c', dependsOn: ['a'] }),
    ]
    expect(readyTasks(tasks).map((t) => t.id)).toEqual(['a'])
    tasks[0]!.status = 'done'
    expect(readyTasks(tasks).map((t) => t.id).sort()).toEqual(['b', 'c'])
  })
})

describe('edit safety classification', () => {
  it('forbids set_source without snapshot', () => {
    const r = classifyEdit({
      ops: [{ op: 'set_source', target: { path: 'ServerScriptService.Main' } }],
      snapshotPaths: [],
    })
    expect(r.cls).toBe('forbidden')
  })

  it('consequential when snapshotted', () => {
    const r = classifyEdit({
      ops: [{ op: 'set_source', target: { path: 'ServerScriptService.Main' } }],
      snapshotPaths: ['ServerScriptService.Main'],
    })
    expect(r.cls).toBe('consequential')
  })

  it('create under known parent stays benign-ish', () => {
    const r = classifyEdit({
      ops: [{ op: 'create_instance', parent: { path: 'StarterGui' }, className: 'ScreenGui', name: 'NexusUI' }],
      snapshotPaths: [],
    })
    expect(r.cls).toBe('benign')
  })
})

describe('ui tree validation', () => {
  it('detects orphans and missing children', () => {
    const errors = validateTree({
      rootId: 'root',
      elements: [
        { id: 'root', kind: 'ScreenGui', name: 'r', rect: { x: 0, y: 0, w: 1, h: 1 }, children: ['ghost'] },
        { id: 'orphan', kind: 'Frame', name: 'o', rect: { x: 0, y: 0, w: 0.5, h: 0.5 }, children: [] },
      ],
      sourceSize: { w: 100, h: 100 },
      palette: [],
      detectedBy: 'local-analyzer',
      confidence: 0.5,
    })
    expect(errors.join('\n')).toMatch(/ghost/)
    expect(errors.join('\n')).toMatch(/orphan/)
  })
})

describe('wikilinks', () => {
  it('extracts and backlinks', () => {
    expect(extractWikilinks('see [[Tutorial Fix]] and [[Config|the config]]')).toEqual([
      'Tutorial Fix',
      'Config',
    ])
    const back = buildBacklinks([
      { id: 'd1', title: 'Home', body: 'goes to [[Tutorial]]' },
      { id: 'd2', title: 'Tutorial', body: 'back to [[Home]] and [[Missing]]' },
    ])
    expect(back.get('d1')).toEqual(['d2'])
    expect(back.get('d2')).toEqual(['d1'])
  })
})

describe('timeline validation', () => {
  it('rejects overlapping and out-of-range clips', () => {
    const assets = new Map<string, VideoAsset>([
      ['a1', { id: 'a1', path: 'x.mp4', durationSec: 10, width: 1920, height: 1080, fps: 30, hasAudio: true, addedAt: '' }],
    ])
    const errors = validateTimeline(
      [
        { id: 'c1', assetId: 'a1', startSec: 0, endSec: 5, kind: 'keep', zoom: 1 },
        { id: 'c2', assetId: 'a1', startSec: 4, endSec: 6, kind: 'keep', zoom: 1 },
        { id: 'c3', assetId: 'a1', startSec: 9, endSec: 12, kind: 'keep', zoom: 1 },
        { id: 'c4', assetId: 'ghost', startSec: 0, endSec: 1, kind: 'keep', zoom: 1 },
      ],
      assets,
    )
    expect(errors.join('\n')).toMatch(/overlaps/)
    expect(errors.join('\n')).toMatch(/exceeds/)
    expect(errors.join('\n')).toMatch(/unknown asset/)
  })
})
