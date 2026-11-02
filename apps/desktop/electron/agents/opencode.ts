/**
 * OpenCode: real local CLI sessions, NOT consumer ChatGPT browser tabs.
 *
 * Uses the documented "opencode run --format json --agent plan|build" interface.
 * Prompt text goes into a private temporary file and is attached with --file,
 * never interpolated into cmd.exe / PowerShell argv. Existing OpenCode project
 * configuration owns model selection, auth and Blender MCP. No --auto flag.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentAdapter, AgentRunHandle } from './types.js'
import { execCapture, killTree, shellQuote } from './types.js'
import type { AgentDiscoverInfo, AgentEvent, AgentTaskSpec } from '@nexus/shared'

const MAX_TEXT = 1024 * 1024
const SESSION_ID = /^ses_[A-Za-z0-9_-]{6,100}$/
const MODEL_ID = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:/-]+$/
const q = shellQuote

export function openCodeRunArgs(spec: Pick<AgentTaskSpec, 'sandbox' | 'resumeSessionId' | 'images'>, promptFile: string, model?: string): string[] {
  if (!promptFile) throw Error('Missing private OpenCode request file')
  const args = ['run', '--format', 'json', '--agent', spec.sandbox === 'read-only' ? 'plan' : 'build']
  if (spec.resumeSessionId) {
    if (!SESSION_ID.test(spec.resumeSessionId)) throw Error('Invalid OpenCode session ID')
    args.push('--session', spec.resumeSessionId)
  }
  if (model) {
    if (!MODEL_ID.test(model) || model.length > 120) throw Error('Invalid OpenCode provider/model ID')
    args.push('--model', model)
  }
  for (const f of [...spec.images, promptFile]) args.push('--file', f)
  // Never use --auto or auto-approve. The user controls tool approvals.
  args.push('Follow the attached NEXUS task instructions. Do not assume unavailable MCP tools are connected.')
  return args
}

export function parseOpenCodeEvent(line: string, ts = Date.now()): {
  sessionId?: string
  event?: AgentEvent
  text?: string
} {
  let raw: unknown
  try { raw = JSON.parse(line) } catch { return {} }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const obj = raw as Record<string, unknown>
  const sessionId = typeof obj.sessionID === 'string' && SESSION_ID.test(obj.sessionID)
    ? obj.sessionID : undefined
  const part = obj.part && typeof obj.part === 'object' ? obj.part as Record<string, unknown> : {}
  if (obj.type === 'text' && typeof part.text === 'string') {
    return { sessionId, text: part.text,
      event: { type: 'assistant', text: part.text, ts } }
  }
  if (obj.type === 'tool_use' && typeof part.tool === 'string') {
    const state = part.state && typeof part.state === 'object' ? part.state as Record<string, unknown> : {}
    return {sessionId, event: {type:'tool',tool:part.tool,
      input: JSON.stringify(state.input ?? {}).slice(0,2000),ts}}
  }
  if (obj.type === 'error') {
    // Never relay raw errors; providers sometimes echo secrets or user prompts.
    return {sessionId,event:{type:'error',message:'OpenCode returned an error; inspect the local CLI logs',ts}}
  }
  return {sessionId}
}

export class OpenCodeAdapter implements AgentAdapter {
  readonly kind = 'opencode'

  async discover(): Promise<AgentDiscoverInfo & {installed:boolean}> {
    const v = await execCapture('opencode',['--version'],{timeoutMs:12_000})
    const installed = !v.failed && Boolean(v.stdout.trim())
    // OpenCode owns credentials. Never read its auth.json or emit token values.
    const auth = installed ? await execCapture('opencode',['auth','list'],{timeoutMs:12_000}) : null
    const model = process.env.NEXUS_OPENCODE_MODEL?.trim()
    const explicitOpenAI = Boolean(model?.startsWith('openai/'))
    const authenticated = !installed ? false :
      !auth || auth.failed ? undefined :
      explicitOpenAI ? /\bopenai\b/i.test(auth.stdout) : undefined
    return {
      kind: this.kind, label:'OpenCode (GPT/other configured provider)', command:'opencode',
      installed, version:installed?v.stdout.trim().split('\n')[0]:undefined,
      authenticated, authHint:'Run opencode auth login openai and choose a GPT model in your OpenCode project; NEXUS never reads credentials.',
      capabilities:installed?['headless-task','streaming','sessions','patches','tools','cancel','images']:[],
      notes: installed
        ? ['Each NEXUS worker uses a distinct OpenCode CLI session. Configure Blender MCP in the project opencode.json and verify opencode mcp list. ChatGPT Free browser tabs remain separate.']
        : ['Install OpenCode and ensure opencode is on PATH; then authenticate through the official OpenCode CLI.'],
    }
  }

  async run(taskId:string,spec:AgentTaskSpec,onEvent:(event:AgentEvent)=>void):Promise<AgentRunHandle> {
    const directory=mkdtempSync(join(tmpdir(),'nexus-opencode-'))
    const requestFile=join(directory,'request.md')
    writeFileSync(requestFile,spec.prompt,{mode:0o600})
    let args:string[]
    try {
      args=openCodeRunArgs(spec,requestFile,process.env.NEXUS_OPENCODE_MODEL?.trim())
    } catch(e) {rmSync(directory,{recursive:true,force:true});throw e}
    // The existing NEXUS knowledge MCP args target Codex/Claude syntax;
    // OpenCode instead reads the project's own opencode.json MCP entries.
    let child:ChildProcess
    try {
      child=spawn(['opencode',...args.map(q)].join(' '),{
        shell:true,windowsHide:true,cwd:spec.cwd,
        env:{...process.env,NEXUS_SUBAGENT:taskId},
        stdio:['ignore','pipe','pipe'],
      })
    } catch(e) {rmSync(directory,{recursive:true,force:true});throw e}
    let completed=false
    let timedOut=false
    let receivedText=false
    let finalText=''
    let buffer=''
    let sessionId:string|undefined
    const emit=(event:AgentEvent)=>onEvent(event)
    emit({type:'started',ts:Date.now()})
    const timer=setTimeout(()=>{timedOut=true;killTree(child)},spec.timeoutMs)
    const processLine=(line:string)=>{
      const event=parseOpenCodeEvent(line)
      if(event.sessionId && !sessionId){
        sessionId=event.sessionId
        emit({type:'started',sessionId,ts:Date.now()})
      }
      if(event.text){
        receivedText=true
        // Explicit bound avoids unbounded log/context growth.
        finalText=(finalText+event.text).slice(-MAX_TEXT)
      }
      if(event.event)emit(event.event)
    }
    child.stdout?.on('data',(chunk:Buffer)=>{
      buffer+=chunk.toString()
      if(buffer.length>MAX_TEXT){buffer='';emit({type:'error',message:'OpenCode JSON stream exceeded buffer limit',ts:Date.now()});killTree(child);return}
      let i:number
      while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);processLine(line)}
    })
    // Do not forward raw stderr (may contain private request or auth details).
    child.stderr?.on('data',()=>undefined)
    const finish=async(code:number|null)=>{
      if(completed)return
      completed=true
      clearTimeout(timer)
      if(buffer.trim())processLine(buffer.trim())
      rmSync(directory,{recursive:true,force:true})
      let diff:string|undefined
      if(spec.sandbox==='workspace-write' && !timedOut){
        const res=await execCapture('git',['diff','HEAD'],{timeoutMs:30_000,cwd:spec.cwd})
        if(!res.failed && res.stdout.trim())diff=res.stdout
      }
      if(timedOut)emit({type:'error',message:'OpenCode task timed out',ts:Date.now()})
      if(code===0 && !receivedText)emit({type:'error',
        message:'OpenCode returned no assistant text; do not treat this task as successful (check its session locally)',ts:Date.now()})
      emit({type:'finished',ok:code===0&&!timedOut&&receivedText,exitCode:code,
        resultText:receivedText?finalText:undefined,diff,ts:Date.now()})
    }
    child.once('error',()=>{
      emit({type:'error',message:'OpenCode executable failed to start',ts:Date.now()})
      void finish(null)
    })
    child.once('close',code=>void finish(code))
    return {taskId,cancel:async()=>{timedOut=true;killTree(child)}}
  }
}
