import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { analyzeProject } from '../src/index.js'
import type { SourceFile } from '../src/index.js'
import type { CodeEdgeKind, CodeGraph, CodeNode } from '@nexus/shared'

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')

function fixtureSource(name: string): string {
  return readFileSync(join(fixturesDir, name), 'utf8')
}

const MAIN = 'file:src/server/main.server.luau'
const PLAYERDATA = 'file:src/server/playerdata.luau'
const ANALYTICS = 'file:src/server/analytics.server.luau'
const REMOTES = 'file:src/shared/remotes.luau'
const CONFIG = 'file:src/shared/config.luau'
const TUTORIAL = 'file:src/client/tutorial.client.luau'

function buildProject(): CodeGraph {
  const files: SourceFile[] = [
    {
      filePath: 'src/server/main.server.luau',
      instancePath: 'ServerScriptService/Game/Main',
      source: fixtureSource('main.server.luau'),
    },
    {
      filePath: 'src/server/playerdata.luau',
      instancePath: 'ServerScriptService/Game/PlayerData',
      source: fixtureSource('playerdata.luau'),
    },
    {
      filePath: 'src/server/analytics.server.luau',
      instancePath: 'ServerScriptService/Game/Analytics',
      source: fixtureSource('analytics.server.luau'),
    },
    {
      filePath: 'src/shared/remotes.luau',
      instancePath: 'ReplicatedStorage/Shared/Remotes',
      source: fixtureSource('remotes.luau'),
    },
    {
      filePath: 'src/shared/config.luau',
      instancePath: 'ReplicatedStorage/Shared/Config',
      source: fixtureSource('config.luau'),
    },
    {
      filePath: 'src/client/tutorial.client.luau',
      instancePath: 'StarterPlayer/StarterPlayerScripts/Tutorial',
      source: fixtureSource('tutorial.client.luau'),
    },
  ]
  return analyzeProject(files)
}

function nodeById(graph: CodeGraph, id: string): CodeNode | undefined {
  return graph.nodes.find((n) => n.id === id)
}

function hasEdge(graph: CodeGraph, from: string, to: string, kind: CodeEdgeKind): boolean {
  return graph.edges.some((e) => e.from === from && e.to === to && e.kind === kind)
}

function edgeCount(graph: CodeGraph, from: string, to: string, kind: CodeEdgeKind): number {
  return graph.edges.filter((e) => e.from === from && e.to === to && e.kind === kind).length
}

describe('mini project analysis', () => {
  const graph = buildProject()

  it('produces the expected node ids', () => {
    const ids = new Set(graph.nodes.map((n) => n.id))
    for (const id of [MAIN, PLAYERDATA, ANALYTICS, REMOTES, CONFIG, TUTORIAL]) {
      expect(ids.has(id), id).toBe(true)
    }
    for (const id of [
      'remote:ThrowRequest',
      'remotefn:GetData',
      'datastore:PlayerData',
      'event:first_throw',
      'event:coin_purchase',
      'event:session_start',
      'event:tutorial_step',
      'service:ReplicatedStorage',
      'service:Players',
      'service:DataStoreService',
      'service:AnalyticsService',
    ]) {
      expect(ids.has(id), id).toBe(true)
    }
  })

  it('assigns node kinds (including ui/gameplay heuristics)', () => {
    expect(nodeById(graph, MAIN)?.kind).toBe('gameplay_system') // >=3 outgoing requires, no incoming
    expect(nodeById(graph, PLAYERDATA)?.kind).toBe('module')
    expect(nodeById(graph, ANALYTICS)?.kind).toBe('script') // not named *Service/*System, <3 requires
    expect(nodeById(graph, REMOTES)?.kind).toBe('module')
    expect(nodeById(graph, CONFIG)?.kind).toBe('module')
    expect(nodeById(graph, TUTORIAL)?.kind).toBe('localscript')
    expect(nodeById(graph, 'remote:ThrowRequest')?.kind).toBe('remote_event')
    expect(nodeById(graph, 'remotefn:GetData')?.kind).toBe('remote_function')
    expect(nodeById(graph, 'datastore:PlayerData')?.kind).toBe('datastore')
    expect(nodeById(graph, 'event:first_throw')?.kind).toBe('analytics_event')
    expect(nodeById(graph, 'service:Players')?.kind).toBe('service')
  })

  it('file nodes carry instancePath, filePath, lines and meta on symbol nodes', () => {
    const main = nodeById(graph, MAIN)
    expect(main?.instancePath).toBe('ServerScriptService/Game/Main')
    expect(main?.filePath).toBe('src/server/main.server.luau')
    expect(main?.name).toBe('Main')
    expect(main?.lines).toBe(fixtureSource('main.server.luau').split('\n').length)
    expect(nodeById(graph, 'remote:ThrowRequest')?.meta?.name).toBe('ThrowRequest')
    expect(nodeById(graph, 'event:tutorial_step')?.meta?.name).toBe('tutorial_step')
    expect(nodeById(graph, 'datastore:PlayerData')?.meta?.name).toBe('PlayerData')
  })

  it('resolves requires across all three path forms', () => {
    expect(hasEdge(graph, MAIN, REMOTES, 'requires')).toBe(true) // game.ReplicatedStorage.A.B
    expect(hasEdge(graph, MAIN, CONFIG, 'requires')).toBe(true) // game:GetService("ReplicatedStorage").A.B
    expect(hasEdge(graph, MAIN, PLAYERDATA, 'requires')).toBe(true) // script.Parent.X
    expect(hasEdge(graph, TUTORIAL, REMOTES, 'requires')).toBe(true) // game.ReplicatedStorage.A.B
  })

  it('links the ThrowRequest fires/listens pair and the GetData invokes/handles pair', () => {
    expect(hasEdge(graph, TUTORIAL, 'remote:ThrowRequest', 'fires')).toBe(true)
    expect(hasEdge(graph, MAIN, 'remote:ThrowRequest', 'listens')).toBe(true)
    expect(hasEdge(graph, TUTORIAL, 'remotefn:GetData', 'invokes')).toBe(true)
    expect(hasEdge(graph, MAIN, 'remotefn:GetData', 'handles')).toBe(true)
  })

  it('records remote creations from the remotes module', () => {
    expect(hasEdge(graph, REMOTES, 'remote:ThrowRequest', 'creates')).toBe(true)
    expect(hasEdge(graph, REMOTES, 'remotefn:GetData', 'creates')).toBe(true)
  })

  it('records analytics tracks edges', () => {
    expect(hasEdge(graph, TUTORIAL, 'event:tutorial_step', 'tracks')).toBe(true)
    expect(hasEdge(graph, ANALYTICS, 'event:first_throw', 'tracks')).toBe(true)
    expect(hasEdge(graph, ANALYTICS, 'event:coin_purchase', 'tracks')).toBe(true)
    expect(hasEdge(graph, ANALYTICS, 'event:session_start', 'tracks')).toBe(true)
  })

  it('records datastore reads and writes', () => {
    expect(hasEdge(graph, PLAYERDATA, 'datastore:PlayerData', 'reads')).toBe(true)
    expect(hasEdge(graph, PLAYERDATA, 'datastore:PlayerData', 'writes')).toBe(true)
    expect(edgeCount(graph, PLAYERDATA, 'datastore:PlayerData', 'writes')).toBe(1) // SetAsync+UpdateAsync dedup
  })

  it('records uses_service edges', () => {
    expect(hasEdge(graph, MAIN, 'service:ReplicatedStorage', 'uses_service')).toBe(true)
    expect(hasEdge(graph, MAIN, 'service:Players', 'uses_service')).toBe(true)
    expect(hasEdge(graph, PLAYERDATA, 'service:DataStoreService', 'uses_service')).toBe(true)
    expect(hasEdge(graph, ANALYTICS, 'service:AnalyticsService', 'uses_service')).toBe(true)
    expect(hasEdge(graph, TUTORIAL, 'service:ReplicatedStorage', 'uses_service')).toBe(true)
  })

  it('edges carry source locations', () => {
    const tutorialSource = fixtureSource('tutorial.client.luau')
    const fireLine = tutorialSource.split('\n').findIndex((l) => l.includes('ThrowRequest:FireServer')) + 1
    const firesEdge = graph.edges.find(
      (e) => e.from === TUTORIAL && e.to === 'remote:ThrowRequest' && e.kind === 'fires',
    )
    expect(firesEdge?.source?.filePath).toBe('src/client/tutorial.client.luau')
    expect(firesEdge?.source?.line).toBe(fireLine)
  })

  it('is deduplicated and warning-free', () => {
    expect(new Set(graph.nodes.map((n) => n.id)).size).toBe(graph.nodes.length)
    expect(new Set(graph.edges.map((e) => `${e.from}|${e.to}|${e.kind}`)).size).toBe(graph.edges.length)
    expect(graph.warnings).toEqual([])
  })

  it('has a valid generatedAt timestamp', () => {
    expect(() => new Date(graph.generatedAt)).not.toThrow()
    expect(new Date(graph.generatedAt).getTime()).not.toBeNaN()
  })
})
