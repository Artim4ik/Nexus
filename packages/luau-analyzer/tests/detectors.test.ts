import { describe, expect, it } from 'vitest'
import { analyzeProject } from '../src/index.js'
import type { SourceFile } from '../src/index.js'
import type { CodeEdgeKind, CodeGraph, CodeNode } from '@nexus/shared'

function analyzeOne(source: string, file?: Partial<SourceFile>): CodeGraph {
  return analyzeProject([{ filePath: file?.filePath ?? 'src/test.luau', source, ...file }])
}

function hasEdge(graph: CodeGraph, from: string, to: string, kind: CodeEdgeKind): boolean {
  return graph.edges.some((e) => e.from === from && e.to === to && e.kind === kind)
}

function edgeCount(graph: CodeGraph, from: string, to: string, kind: CodeEdgeKind): number {
  return graph.edges.filter((e) => e.from === from && e.to === to && e.kind === kind).length
}

function nodeById(graph: CodeGraph, id: string): CodeNode | undefined {
  return graph.nodes.find((n) => n.id === id)
}

function fileNode(graph: CodeGraph): CodeNode {
  const node = graph.nodes.find((n) => n.id.startsWith('file:'))
  expect(node).toBeDefined()
  return node as CodeNode
}

describe('immunity: comments and strings never produce findings', () => {
  it('ignores detector patterns inside comments and string literals', () => {
    const source = [
      '-- ThrowRequest:FireServer() and require(1234)',
      '--[[ local hidden = Instance.new("RemoteEvent") ]]',
      '--[==[ NexusTelemetry:Track("shadow") GetDataStore("Nope") ]==]',
      'local s = [[FireServer]]',
      'local quoted = "AnalyticsService:LogCustomEvent(\\"in_string\\")"',
      "local single = 'store:SetAsync(\"k\", 1)'",
      'local mixed = [[remotes.ThrowRequest:FireServer(1)]]',
      'local bridged = [[ text :GetDataStore("Masked") and :WaitForChild("Masked2") ]]',
      'local name = "OnServerEvent"',
      'print(s, quoted, single, mixed, bridged, name)',
    ].join('\n')
    const graph = analyzeOne(source)
    expect(graph.nodes.length).toBe(1) // the file node only
    expect(graph.edges.length).toBe(0)
    expect(graph.warnings.length).toBe(0)
  })

  it('a string like local s = [[FireServer]] alone does nothing', () => {
    const graph = analyzeOne('local s = [[FireServer]]\n')
    expect(graph.nodes.length).toBe(1)
    expect(graph.edges.length).toBe(0)
  })
})

describe('require warnings', () => {
  it('warns on numeric and dynamic requires with line numbers', () => {
    const source = [
      'local a = require(123456)',
      'local b = require(someVar)',
      'local c = require(getPath())',
      'local d = require(game.ReplicatedStorage.Shared.Missing)',
      'local e = require(script.Parent.Nope)',
    ].join('\n')
    const graph = analyzeOne(source, { instancePath: 'ReplicatedStorage/Shared/Here' })
    expect(graph.warnings.map((w) => w.message)).toEqual([
      'numeric require not resolvable: 123456',
      'dynamic require not resolvable: someVar',
      'dynamic require not resolvable: getPath()',
      'require target not found: ReplicatedStorage/Shared/Missing',
      'require target not found: ReplicatedStorage/Shared/Nope',
    ])
    expect(graph.warnings.map((w) => w.line)).toEqual([1, 2, 3, 4, 5])
    expect(graph.warnings.every((w) => w.filePath === 'src/test.luau')).toBe(true)
    expect(graph.edges.filter((e) => e.kind === 'requires').length).toBe(0)
  })
})

describe('deduplication', () => {
  it('collapses repeated fires and repeated requires into single edges', () => {
    const config: SourceFile = {
      filePath: 'src/shared/config.luau',
      instancePath: 'ReplicatedStorage/Shared/Config',
      source: 'return {}\n',
    }
    const main: SourceFile = {
      filePath: 'src/main.luau',
      source: [
        'local remotes = {}',
        'local ThrowRequest = remotes:WaitForChild("ThrowRequest")',
        'ThrowRequest:FireServer()',
        'ThrowRequest:FireServer()',
        'ThrowRequest:FireServer(1, 2)',
        'local a = require(game.ReplicatedStorage.Shared.Config)',
        'local b = require(game.ReplicatedStorage.Shared.Config)',
      ].join('\n'),
    }
    const graph = analyzeProject([config, main])
    expect(edgeCount(graph, 'file:src/main.luau', 'remote:ThrowRequest', 'fires')).toBe(1)
    expect(edgeCount(graph, 'file:src/main.luau', 'file:src/shared/config.luau', 'requires')).toBe(1)
    expect(new Set(graph.edges.map((e) => `${e.from}|${e.to}|${e.kind}`)).size).toBe(graph.edges.length)
  })
})

describe('ui detection', () => {
  const hudSource = [
    'local Players = game:GetService("Players")',
    'local playerGui = Players.LocalPlayer:WaitForChild("PlayerGui")',
    'local gui = Instance.new("ScreenGui")',
    'gui.Name = "TutorialGui"',
    'gui.Parent = playerGui',
    'local frame = Instance.new("Frame")',
  ].join('\n')

  it('marks LocalScripts that create UI or touch PlayerGui as ui_controller', () => {
    const graph = analyzeOne(hudSource, { filePath: 'src/client/hud.client.luau', kind: 'localscript' })
    const node = fileNode(graph)
    expect(node.kind).toBe('ui_controller')
    expect(hasEdge(graph, node.id, 'ui:TutorialGui', 'creates')).toBe(true)
    expect(hasEdge(graph, node.id, 'ui:frame', 'creates')).toBe(true)
    expect(nodeById(graph, 'ui:TutorialGui')?.meta?.uiClass).toBe('ScreenGui')
  })

  it('also marks via bare PlayerGui access, but leaves modules unmarked', () => {
    const localscript = analyzeOne('local gui = Instance.new("ScreenGui")\ngui.Parent = player.PlayerGui\n', {
      filePath: 'src/client/x.client.luau',
    })
    expect(fileNode(localscript).kind).toBe('ui_controller')

    const module = analyzeOne(hudSource, { filePath: 'src/hudmod.luau' })
    const modNode = fileNode(module)
    expect(modNode.kind).toBe('module') // UI marking only applies to LocalScripts
    expect(hasEdge(module, modNode.id, 'ui:TutorialGui', 'creates')).toBe(true) // creates edges remain
  })
})

describe('remote usage detection', () => {
  it('supports the direct-string dot form, chained WaitForChild and both listen forms', () => {
    const source = [
      'local remotes = game:GetService("ReplicatedStorage"):WaitForChild("Remotes")',
      'remotes.ThrowRequest:FireServer(target)',
      'remotes.CoinCollected:FireAllClients()',
      'remotes:WaitForChild("Chained"):FireClient(player)',
      'local Foo = remotes:FindFirstChild("Foo")',
      'Foo:OnServerEvent(function() end)',
      'Foo.OnServerEvent:Connect(function() end)',
      'remotes.GetData:InvokeServer()',
    ].join('\n')
    const graph = analyzeOne(source)
    const file = fileNode(graph)
    expect(hasEdge(graph, file.id, 'remote:ThrowRequest', 'fires')).toBe(true)
    expect(hasEdge(graph, file.id, 'remote:CoinCollected', 'fires')).toBe(true)
    expect(hasEdge(graph, file.id, 'remote:Chained', 'fires')).toBe(true)
    expect(edgeCount(graph, file.id, 'remote:Foo', 'listens')).toBe(1) // colon form + .Connect form dedup
    expect(hasEdge(graph, file.id, 'remotefn:GetData', 'invokes')).toBe(true)
    expect(nodeById(graph, 'remote:ThrowRequest')?.kind).toBe('remote_event')
    expect(nodeById(graph, 'remotefn:GetData')?.kind).toBe('remote_function') // inferred from InvokeServer
  })

  it('warns when a created remote has no .Name assignment', () => {
    const graph = analyzeOne('local ev = Instance.new("RemoteEvent")\nev.Parent = game.ReplicatedStorage\n')
    const file = fileNode(graph)
    expect(nodeById(graph, 'remote:ev')?.kind).toBe('remote_event')
    expect(hasEdge(graph, file.id, 'remote:ev', 'creates')).toBe(true)
    expect(graph.warnings.some((w) => /inferred from variable 'ev'/.test(w.message))).toBe(true)
  })

  it('warns on anonymous remote creation without any binding', () => {
    const graph = analyzeOne('table.insert(list, Instance.new("RemoteEvent"))\n')
    expect(graph.warnings.some((w) => /anonymous RemoteEvent creation/.test(w.message))).toBe(true)
    expect(graph.nodes.some((n) => n.kind === 'remote_event')).toBe(false)
  })
})

describe('datastore detection', () => {
  it('tracks reads/writes through the bound variable and the bare name form', () => {
    const source = [
      'local DataStoreService = game:GetService("DataStoreService")',
      'local store = DataStoreService:GetDataStore("Leaderboard")',
      'store:GetAsync("a")',
      'store:SetAsync("a", 1)',
      'store:UpdateAsync("a", function(old) return old end)',
      'Leaderboard:IncrementAsync("b")',
      'UnknownStore:RemoveAsync("c")',
    ].join('\n')
    const graph = analyzeOne(source)
    const file = fileNode(graph)
    expect(nodeById(graph, 'datastore:Leaderboard')).toBeDefined()
    expect(edgeCount(graph, file.id, 'datastore:Leaderboard', 'reads')).toBe(1)
    expect(edgeCount(graph, file.id, 'datastore:Leaderboard', 'writes')).toBe(1)
    expect(nodeById(graph, 'datastore:UnknownStore')).toBeUndefined() // never declared -> skipped
  })
})

describe('service detection', () => {
  it('recognizes GetService and game.X forms, ignoring non-list game members', () => {
    const source = [
      'local Players = game:GetService("Players")',
      'local rs = game.ReplicatedStorage',
      'game:GetService("TweenService")',
      'game.Lighting.Brightness = 1',
      'local ws = game.Workspace',
    ].join('\n')
    const graph = analyzeOne(source)
    const file = fileNode(graph)
    for (const svc of ['service:Players', 'service:ReplicatedStorage', 'service:TweenService', 'service:Lighting']) {
      expect(nodeById(graph, svc), svc).toBeDefined()
    }
    expect(hasEdge(graph, file.id, 'service:Players', 'uses_service')).toBe(true)
    expect(hasEdge(graph, file.id, 'service:ReplicatedStorage', 'uses_service')).toBe(true)
    expect(nodeById(graph, 'service:Workspace')).toBeUndefined()
  })
})

describe('analytics and telemetry detection', () => {
  it('supports AnalyticsService (aliased) and NEXUS telemetry forms', () => {
    const source = [
      'local AS = game:GetService("AnalyticsService")',
      'AS:LogCustomEvent("aliased_event")',
      'AS:LogEconomyEvent("econ_alias")',
      'game:GetService("AnalyticsService"):LogCustomEvent("inline_event")',
      'Telemetry.track("dot_form")',
      'NexusTelemetry:Track("colon_form")',
      'NexusTelemetry:track("lower_method")',
      'analytics:Track("ignored")', // unknown receiver -> no event
    ].join('\n')
    const graph = analyzeOne(source)
    const file = fileNode(graph)
    for (const event of ['aliased_event', 'econ_alias', 'inline_event', 'dot_form', 'colon_form', 'lower_method']) {
      expect(hasEdge(graph, file.id, `event:${event}`, 'tracks'), event).toBe(true)
    }
    expect(graph.edges.filter((e) => e.kind === 'tracks').length).toBe(6)
    expect(nodeById(graph, 'event:dot_form')?.meta?.name).toBe('dot_form')
  })
})

describe('file kind resolution', () => {
  it('defaults kind by extension and honors explicit kinds and path normalization', () => {
    const graph = analyzeProject([
      { filePath: 'src/a.client.luau', source: '' },
      { filePath: 'src/b.server.luau', source: '' },
      { filePath: 'src/c.luau', source: '' },
      { filePath: 'src/d.lua', source: '' },
      { filePath: 'src/e.luau', kind: 'localscript', source: '' },
      { filePath: 'src\\win\\f.luau', source: '' },
      { filePath: './src/g.luau', source: '' },
    ])
    expect(nodeById(graph, 'file:src/a.client.luau')?.kind).toBe('localscript')
    expect(nodeById(graph, 'file:src/b.server.luau')?.kind).toBe('script')
    expect(nodeById(graph, 'file:src/c.luau')?.kind).toBe('module')
    expect(nodeById(graph, 'file:src/d.lua')?.kind).toBe('module')
    expect(nodeById(graph, 'file:src/e.luau')?.kind).toBe('localscript')
    expect(nodeById(graph, 'file:src/win/f.luau')).toBeDefined() // backslash normalized
    expect(nodeById(graph, 'file:src/g.luau')).toBeDefined() // leading ./ stripped
  })
})

describe('gameplay_system heuristic', () => {
  it('marks *Service/*System server scripts under ServerScriptService', () => {
    const graph = analyzeProject([
      { filePath: 'src/coin.luau', instancePath: 'ServerScriptService/CoinService', kind: 'script', source: '' },
      { filePath: 'src/coin2.luau', instancePath: 'ReplicatedStorage/CoinService', kind: 'script', source: '' },
      { filePath: 'src/coin3.luau', instancePath: 'ServerScriptService/HudSystem', kind: 'localscript', source: '' },
    ])
    expect(nodeById(graph, 'file:src/coin.luau')?.kind).toBe('gameplay_system')
    expect(nodeById(graph, 'file:src/coin2.luau')?.kind).toBe('script') // not under ServerScriptService
    expect(nodeById(graph, 'file:src/coin3.luau')?.kind).toBe('localscript') // only base-kind script qualifies
  })

  it('does not mark server scripts that are required by other files', () => {
    const graph = analyzeProject([
      { filePath: 'src/t.luau', instancePath: 'ServerScriptService/DataService', kind: 'script', source: '' },
      {
        filePath: 'src/r.luau',
        source: 'local t = require(game.ServerScriptService.DataService)\n',
      },
    ])
    expect(nodeById(graph, 'file:src/t.luau')?.kind).toBe('script') // incoming require blocks the upgrade
    expect(hasEdge(graph, 'file:src/r.luau', 'file:src/t.luau', 'requires')).toBe(true)
  })
})
