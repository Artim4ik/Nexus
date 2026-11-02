import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { openCodeRunArgs, parseOpenCodeEvent } from '../electron/agents/opencode'
import { buildOrchestratorPlanPrompt } from '../electron/orchestrator/prompts'

const registry = readFileSync(new URL('../electron/agents/registry.ts',import.meta.url),'utf8')
const engine = readFileSync(new URL('../electron/orchestrator/engine.ts',import.meta.url),'utf8')
const center = readFileSync(new URL('../src/views/CommandCenter.tsx',import.meta.url),'utf8')

describe('OpenCode GPT real-CLI NEXUS integration',()=>{
  it('creates isolated, JSON-streamed CLI commands for read-only and writable tasks',()=>{
    const base = {images:[],sandbox:'read-only' as const}
    const args=openCodeRunArgs(base,'C:\\temp\\nexus-request.md','openai/gpt-5.4')
    expect(args).toEqual(['run','--format','json','--agent','plan','--model','openai/gpt-5.4','--file','C:\\temp\\nexus-request.md',
      'Follow the attached NEXUS task instructions. Do not assume unavailable MCP tools are connected.'])
    const implementation=openCodeRunArgs({...base,sandbox:'workspace-write'},'/tmp/request.md')
    expect(implementation).toContain('build')
    expect(args).not.toContain('--auto')
    expect(implementation).not.toContain('--auto')
  })
  it('validates session resumption and model identifiers instead of shell interpolation',()=>{
    expect(openCodeRunArgs({images:[],sandbox:'read-only',resumeSessionId:'ses_valid_123456'},
      '/tmp/task.md')).toContain('ses_valid_123456')
    expect(()=>openCodeRunArgs({images:[],sandbox:'read-only',resumeSessionId:'"; Remove-Item C:\\'},
      '/tmp/task.md')).toThrow('Invalid OpenCode session ID')
    expect(()=>openCodeRunArgs({images:[],sandbox:'read-only'},
      '/tmp/task.md','openai/x; rm -rf /')).toThrow('Invalid OpenCode provider/model')
  })
  it('streams actual OpenCode session, assistant text and tool events',()=>{
    const session='ses_d951abfedc78'
    const text=parseOpenCodeEvent(JSON.stringify({type:'text',sessionID:session,
      part:{type:'text',text:'{"tasks":[]}'}}),42)
    expect(text.sessionId).toBe(session)
    expect(text.event).toEqual({type:'assistant',text:'{"tasks":[]}',ts:42})
    const tool=parseOpenCodeEvent(JSON.stringify({type:'tool_use',sessionID:session,
      part:{type:'tool',tool:'blender_get_scene_info',state:{input:{}}}}),43)
    expect(tool.event?.type).toBe('tool')
    expect(tool.sessionId).toBe(session)
    expect(parseOpenCodeEvent('{not-json')).toEqual({})
  })
  it('does not expose raw provider errors containing possible secrets',()=>{
    const msg=parseOpenCodeEvent(JSON.stringify({type:'error',error:'secret=NEVER-LEAK'}))
    expect(JSON.stringify(msg)).not.toContain('NEVER-LEAK')
    expect(msg.event?.type).toBe('error')
  })
  it('registers an executable adapter; consumer ChatGPT chats remain distinct',()=>{
    expect(registry).toContain('this.register(new OpenCodeAdapter())')
    expect(center).toContain('OpenCode (GPT) / Claude Code / Codex')
    expect(center).toContain('ChatGPT browser tabs do not count as running workers')
  })
  it('planner sends required task-array schema and preserves user requirements',()=>{
    const prompt=buildOrchestratorPlanPrompt('Build Blender duck; no import_asset')
    expect(prompt).toContain('{"tasks":')
    expect(prompt).toContain('acceptanceCriteria')
    expect(prompt).toContain('no import_asset')
    expect(engine).toContain('buildOrchestratorPlanPrompt(input.request)')
    expect(engine).not.toContain('Output was:')
  })
})
