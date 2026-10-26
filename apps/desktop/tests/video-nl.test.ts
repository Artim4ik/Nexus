/**
 * NL video editing tests: deterministic intent parser (RU+EN), agent path
 * through a real spawned ScriptAdapter process (valid / invalid JSON /
 * timeout), and validation guarantees (never partial application).
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyNlEdit, nlEditWithAgent, extractJsonArray, extractAgentClips } from '../electron/video/nl-edit.js'
import { ScriptAdapter } from '../electron/agents/script-adapter.js'
import type { TimelineClip, VideoAsset, VideoProject } from '@nexus/shared'

let tmp: string

function makeAsset(id: string, durationSec = 60): [string, VideoAsset] {
  return [id, { id, path: `${id}.mp4`, durationSec, width: 1920, height: 1080, fps: 30, hasAudio: true, addedAt: '' }]
}

function makeProject(clips: TimelineClip[], scenes: VideoProject['scenes'] = []): VideoProject {
  return {
    id: 'p1',
    name: 'test',
    assetIds: ['a1', 'a2'],
    scenes,
    clips,
    captions: [],
    exportFormat: 'landscape',
    createdAt: '',
    updatedAt: '',
  }
}

function clip(id: string, assetId: string, startSec: number, endSec: number, kind: TimelineClip['kind'] = 'keep', zoom = 1): TimelineClip {
  return { id, assetId, startSec, endSec, kind, zoom }
}

const baseClips = (): TimelineClip[] => [
  clip('c1', 'a1', 0, 10),
  clip('c2', 'a1', 10, 25),
  clip('c3', 'a1', 25, 40),
  clip('c4', 'a2', 5, 20, 'highlight'),
]

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-video-nl-'))
})

afterAll(() => {
  // killed agent children may still hold the tmp dir briefly on Windows —
  // retry before giving up; cleanup is best-effort (OS temp cleaner catches strays)
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      rmSync(tmp, { recursive: true, force: true })
      return
    } catch {
      const start = Date.now()
      while (Date.now() - start < 400) { /* busy-wait 400ms */ }
    }
  }
})

describe('extractJsonArray', () => {
  it('finds a balanced array inside prose and code fences', () => {
    const text = 'Here you go:\n```json\n[{"a":1},{"b":"[x]"}]\n```\nDone'
    expect(JSON.parse(extractJsonArray(text) ?? 'null')).toEqual([{ a: 1 }, { b: '[x]' }])
  })
  it('returns null without an array', () => {
    expect(extractJsonArray('no brackets here')).toBeNull()
  })
})

describe('extractAgentClips — real-world agent dialects', () => {
  const CLIPS = [{ assetId: 'a1', startSec: 0, endSec: 5, kind: 'highlight', zoom: 1.5 }]

  it('bare array survives', () => {
    expect(extractAgentClips(JSON.stringify(CLIPS))).toEqual(CLIPS)
  })

  it('object wrapper {"clips": [...]} unwraps', () => {
    expect(extractAgentClips('Here: ' + JSON.stringify({ clips: CLIPS }))).toEqual(CLIPS)
  })

  it('{"timeline": [...]} unwraps', () => {
    expect(extractAgentClips(JSON.stringify({ timeline: CLIPS }))).toEqual(CLIPS)
  })

  it('markdown fences + prose around the array', () => {
    expect(extractAgentClips('```json\n' + JSON.stringify(CLIPS) + '\n``` — готово!')).toEqual(CLIPS)
  })

  it('trailing commas (the classic agent slip) are repaired', () => {
    const sloppy = '[{ "assetId": "a1", "startSec": 0, "endSec": 5, "kind": "highlight", "zoom": 1.5, },]'
    expect(extractAgentClips(sloppy)).toHaveLength(1)
  })

  it('{"clips": ...} with trailing commas inside', () => {
    const sloppy = '{ "clips": [{ "assetId": "a1", "startSec": 0, "endSec": 5, },], "note": "x" }'
    expect(extractAgentClips(sloppy)).toHaveLength(1)
  })

  it('no JSON at all → null', () => {
    expect(extractAgentClips('I trimmed the video for you!')).toBeNull()
  })
})

describe('deterministic parser — trim to first N seconds', () => {
  it('RU «первые 30 секунд» truncates the clip crossing the boundary', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const res = applyNlEdit(makeProject(baseClips()), assets, 'первые 30 секунд')
    expect(res.ok).toBe(true)
    expect(res.applied.join(' ')).toMatch(/30 сек/)
    // c1 10s + c2 15s = 25s, c3 keeps 5s (25→30), c4 dropped
    expect(res.project.clips).toHaveLength(3)
    const last = res.project.clips[res.project.clips.length - 1]!
    expect(last.endSec - last.startSec).toBeCloseTo(5, 1)
    const total = res.project.clips.reduce((s, c) => s + (c.endSec - c.startSec), 0)
    expect(total).toBeCloseTo(30, 1)
  })

  it('EN "keep the first 20 seconds" cuts mid-clip', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const res = applyNlEdit(makeProject(baseClips()), assets, 'keep the first 20 seconds')
    expect(res.ok).toBe(true)
    const total = res.project.clips.reduce((s, c) => s + (c.endSec - c.startSec), 0)
    expect(total).toBeCloseTo(20, 1)
  })

  it('EN "trim to 12s" keeps the first 12 seconds of the timeline', () => {
    const assets = new Map([makeAsset('a1')])
    const res = applyNlEdit(makeProject([clip('c1', 'a1', 2, 30)]), assets, 'trim to 12s')
    expect(res.ok).toBe(true)
    const c = res.project.clips[0]!
    expect(c.startSec).toBeCloseTo(2, 1) // head of the clip preserved
    expect(c.endSec - c.startSec).toBeCloseTo(12, 1) // cumulative length = 12s
  })
})

describe('deterministic parser — remove scene', () => {
  it('RU «убери сцену 2» drops clips overlapping scene 2', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const scenes = [
      { startSec: 0, endSec: 12, score: 0.9 },
      { startSec: 12, endSec: 26, score: 0.4 },
      { startSec: 26, endSec: 45, score: 0.6 },
    ]
    const res = applyNlEdit(makeProject(baseClips(), scenes), assets, 'убери сцену 2')
    expect(res.ok).toBe(true)
    // scene 2 = 12-26s: c1 (0-10) is fully outside and survives; c2/c3/c4 all touch 12-26
    expect(res.project.clips).toHaveLength(1)
    expect(res.project.clips[0]!.id).toBe('c1')
  })

  it('EN "delete scene 1" with no scene map falls back to clip index', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const res = applyNlEdit(makeProject(baseClips()), assets, 'delete scene 1')
    expect(res.ok).toBe(true)
    expect(res.project.clips.map((c) => c.id)).toEqual(['c2', 'c3', 'c4'])
  })

  it('out-of-range scene number is a refusal, not a silent no-op', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const res = applyNlEdit(makeProject(baseClips()), assets, 'убери сцену 9')
    expect(res.ok).toBe(false)
    expect(res.changed).toBe(false)
  })
})

describe('deterministic parser — zoom and format', () => {
  it('RU «зум на последнем клипе» sets zoom on the last active clip only', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const res = applyNlEdit(makeProject(baseClips()), assets, 'зум на последнем клипе')
    expect(res.ok).toBe(true)
    const active = res.project.clips.filter((c) => c.kind !== 'cut')
    expect(active[active.length - 1]!.zoom).toBeGreaterThan(1)
    expect(active[0]!.zoom).toBe(1)
  })

  it('EN "make it 9:16" switches export format', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const res = applyNlEdit(makeProject(baseClips()), assets, 'make it 9:16 please')
    expect(res.ok).toBe(true)
    expect(res.project.exportFormat).toBe('tiktok')
  })

  it('combined RU request applies several intents at once', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const res = applyNlEdit(makeProject(baseClips()), assets, 'первые 30 секунд; вертикальный формат')
    expect(res.ok).toBe(true)
    expect(res.applied).toHaveLength(2)
    expect(res.project.exportFormat).toBe('tiktok')
    const total = res.project.clips.reduce((s, c) => s + (c.endSec - c.startSec), 0)
    expect(total).toBeCloseTo(30, 1)
  })

  it('unrecognized request refuses without touching the project', () => {
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const project = makeProject(baseClips())
    const res = applyNlEdit(project, assets, 'сделай красиво и молодежно')
    expect(res.ok).toBe(false)
    expect(res.changed).toBe(false)
    expect(res.project.clips).toEqual(project.clips)
    expect(res.project.exportFormat).toBe(project.exportFormat)
  })

  it('a trim longer than the timeline never extends clips', () => {
    const assets = new Map([makeAsset('a1', 10)])
    const project = makeProject([clip('c1', 'a1', 0, 8)])
    const res = applyNlEdit(project, assets, 'keep the first 30 seconds')
    expect(res.ok).toBe(true)
    const total = res.project.clips.reduce((s, c) => s + (c.endSec - c.startSec), 0)
    expect(total).toBeCloseTo(8, 1) // capped at existing content
    expect(res.project.clips[0]!.endSec).toBeCloseTo(8, 1)
  })
})

describe('agent path (real spawned script adapter)', () => {
  const AGENT_OK = [
    "const spec = JSON.parse(process.env.NEXUS_SPEC || '{}')",
    "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
    "out({ type: 'started', ts: 1 })",
    "const clips = [",
    "  { assetId: 'a1', startSec: 0, endSec: 6, kind: 'highlight', zoom: 1.5 },",
    "  { assetId: 'a2', startSec: 2, endSec: 9, kind: 'keep', zoom: 1 }",
    "]",
    "out({ type: 'finished', ok: true, exitCode: 0, resultText: JSON.stringify(clips), ts: 2 })",
    '',
  ].join('\n')

  const AGENT_GARBAGE = [
    "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
    "out({ type: 'started', ts: 1 })",
    "out({ type: 'finished', ok: true, exitCode: 0, resultText: 'I trimmed the video for you!', ts: 2 })",
    '',
  ].join('\n')

  const AGENT_BAD_SCHEMA = [
    "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
    "out({ type: 'started', ts: 1 })",
    "out({ type: 'finished', ok: true, exitCode: 0, resultText: '[{ \"assetId\": \"ghost\", \"startSec\": 5, \"endSec\": 2 }]', ts: 2 })",
    '',
  ].join('\n')

  const AGENT_HANG = [
    "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
    "out({ type: 'started', ts: 1 })",
    "setInterval(() => out({ type: 'assistant', text: 'thinking', ts: Date.now() }), 100)",
    '',
  ].join('\n')

  it('valid agent JSON replaces the timeline after validation', async () => {
    writeFileSync(join(tmp, 'ok.mjs'), AGENT_OK)
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const project = makeProject(baseClips())
    const res = await nlEditWithAgent({
      request: 'возьми только лучшие моменты первых двух сцен',
      project,
      assets,
      agent: new ScriptAdapter('nl', 'NL', join(tmp, 'ok.mjs')),
      cwd: tmp,
      timeoutMs: 20_000,
    })
    expect(res.ok).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.project.clips).toHaveLength(2)
    expect(res.project.clips[0]!.assetId).toBe('a1')
    expect(res.project.clips[1]!.assetId).toBe('a2')
  })

  it('a format intent in the request is applied on top of the agent timeline (agent JSON carries clips only)', async () => {
    writeFileSync(join(tmp, 'ok-fmt.mjs'), AGENT_OK)
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const res = await nlEditWithAgent({
      request: 'возьми лучшие моменты, формат сделай вертикальным',
      project: makeProject(baseClips()),
      assets,
      agent: new ScriptAdapter('nl', 'NL', join(tmp, 'ok-fmt.mjs')),
      cwd: tmp,
      timeoutMs: 20_000,
    })
    expect(res.ok).toBe(true)
    expect(res.project.clips).toHaveLength(2)
    expect(res.project.exportFormat).toBe('tiktok')
  })

  it('non-JSON agent answer refuses and keeps the project intact', async () => {
    writeFileSync(join(tmp, 'garbage.mjs'), AGENT_GARBAGE)
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const project = makeProject(baseClips())
    const res = await nlEditWithAgent({
      request: 'сократи',
      project,
      assets,
      agent: new ScriptAdapter('nl', 'NL', join(tmp, 'garbage.mjs')),
      cwd: tmp,
      timeoutMs: 20_000,
    })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/JSON/)
    expect(res.project.clips).toEqual(project.clips)
  })

  it('schema-violating agent JSON (unknown asset, end<=start) refuses', async () => {
    writeFileSync(join(tmp, 'bad.mjs'), AGENT_BAD_SCHEMA)
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const project = makeProject(baseClips())
    const res = await nlEditWithAgent({
      request: 'сократи',
      project,
      assets,
      agent: new ScriptAdapter('nl', 'NL', join(tmp, 'bad.mjs')),
      cwd: tmp,
      timeoutMs: 20_000,
    })
    expect(res.ok).toBe(false)
    expect(res.changed).toBe(false)
    expect(res.project.clips).toEqual(project.clips)
  })

  it('hanging agent hits the deadline, is cancelled, and refuses', async () => {
    writeFileSync(join(tmp, 'hang.mjs'), AGENT_HANG)
    const assets = new Map([makeAsset('a1'), makeAsset('a2')])
    const project = makeProject(baseClips())
    const res = await nlEditWithAgent({
      request: 'сократи',
      project,
      assets,
      agent: new ScriptAdapter('nl', 'NL', join(tmp, 'hang.mjs')),
      cwd: tmp,
      timeoutMs: 1_500,
    })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/не уложился|без результата|таймаут/)
    expect(res.project.clips).toEqual(project.clips)
  }, 20_000)
})
