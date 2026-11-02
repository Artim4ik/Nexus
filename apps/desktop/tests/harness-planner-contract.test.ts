import { describe, expect, it, vi } from 'vitest'
import { AgentRegistry } from '../electron/agents/registry'
import type { AgentAdapter } from '../electron/agents/types'
import { Orchestrator } from '../electron/orchestrator/engine'
import { ROLE_SPECS } from '../electron/orchestrator/prompts'
import type { AgentTaskSpec } from '@nexus/shared'

const validPlan = {
  tasks: [
    {
      title: 'Procedural duck body',
      role: 'implementation',
      prompt: 'Create the body using execute_blender_code only',
      dependsOn: [],
      acceptanceCriteria: ['Body mesh exists in Duck_Body collection'],
      needsApproval: true,
    },
    {
      title: 'Duck geometry QA',
      role: 'qa',
      prompt: 'Inspect the body before the next segment',
      dependsOn: [0],
      acceptanceCriteria: ['Body scale and normals verified'],
      needsApproval: false,
    },
  ],
}

function makePlanner(reply: (prompt: string) => string) {
  const seen: AgentTaskSpec[] = []
  const adapter: AgentAdapter = {
    kind: 'planner-fixture',
    discover: async () => ({
      kind: 'planner-fixture',
      label: 'In-memory planner fixture',
      command: 'none',
      installed: true,
      authenticated: true,
      capabilities: [],
      notes: [],
    }),
    run: async (taskId, spec, onEvent) => {
      seen.push(spec)
      onEvent({
        type: 'finished',
        ok: true,
        exitCode: 0,
        resultText: reply(spec.prompt),
        ts: Date.now(),
      })
      return { taskId, cancel: async () => {} }
    },
  }
  const registry = new AgentRegistry([adapter])
  // No SQLite or external CLI is needed: this test checks the actual registry
  // dispatch boundary and the schema contract sent to the planner.
  const orchestrator = new Orchestrator({
    dbBundle: { raw: { open: false } } as unknown as ConstructorParameters<typeof Orchestrator>[0]['dbBundle'],
    registry,
  })
  Object.assign(orchestrator, { pickAgent: async () => 'planner-fixture' })
  return { orchestrator, seen }
}

describe('Harness V2 planner CLI contract', () => {
  it('passes the required DAG schema and the full user request to the agent', async () => {
    const { orchestrator, seen } = makePlanner((prompt) =>
      prompt.includes(ROLE_SPECS.orchestrator.systemPrompt)
        ? '```json\n' + JSON.stringify(validPlan) + '\n```'
        : '```json\n{"goal":"duck","constraints":["procedural only"]}\n```',
    )
    try {
      const request = 'Build a realistic duck in Blender MCP. No import_asset or generate_3d.'
      const result = await orchestrator.planFromRequest({ request, projectRoot: '.' })
      expect(seen).toHaveLength(1)
      expect(seen[0]?.prompt).toContain(ROLE_SPECS.orchestrator.systemPrompt)
      expect(seen[0]?.prompt).toContain(request)
      expect(seen[0]?.sandbox).toBe('read-only')
      expect(result.tasks).toHaveLength(2)
      expect(result.tasks[0]?.status).toBe('pending')
      expect(result.tasks[0]?.needsApproval).toBe(true)
      expect(result.tasks[1]?.dependsOn).toEqual([result.tasks[0]!.id])
    } finally {
      orchestrator.dispose()
    }
  })

  it('rejects goal/constraints-only JSON without creating any tasks', async () => {
    const { orchestrator } = makePlanner(() =>
      '```json\n{"goal":"duck","constraints":["execute_blender_code only"]}\n```',
    )
    const createTask = vi.spyOn(orchestrator, 'createTask')
    try {
      await expect(orchestrator.planFromRequest({
        request: 'Build a duck', projectRoot: '.',
      })).rejects.toThrow('orchestrator produced no valid plan JSON')
      expect(createTask).not.toHaveBeenCalled()
    } finally {
      orchestrator.dispose()
    }
  })
})
