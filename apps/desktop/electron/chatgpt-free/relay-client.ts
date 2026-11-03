import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { ID_RE, RELAY_BRANCH, RELAY_REPO } from './protocol.js'

const exec = promisify(execFile)
const ROOTS = new Set(['project','desktop','documents','downloads','pictures','videos'])
const INVALID_WINDOWS_SEGMENT = /[<>:"|?*\x00-\x1f]/
const RESERVED_WINDOWS_DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i
export type RelayOperation = 'workspace.read'|'workspace.list'|'workspace.mkdir'|'workspace.write'|'workspace.patch'|'workspace.test'
export interface WorkspaceAction {type:RelayOperation;root:string;path:string;purpose:string;content?:string;find?:string;runner?:string}
export interface RelayReceipt {version:number;id:string;status:string;exit_code?:number;stdout?:string;stderr?:string;error?:string;approval_mode?:string}
export function buildRelayRequest(action:WorkspaceAction,id:string):Record<string,unknown> {
  // Validate the path before using string methods on an untrusted IPC payload.
  if (!action || typeof action.path !== 'string') throw Error('Invalid scoped Relay action')
  const parts=action.path.replaceAll('\\','/').split('/')
  if (!ID_RE.test(id)||!ROOTS.has(action.root)||!['workspace.read','workspace.list','workspace.mkdir','workspace.write','workspace.patch','workspace.test'].includes(action.type)||
    !action.path||action.path.length>350||/^[A-Za-z]:/.test(action.path)||action.path.startsWith('/')||
    parts.some(x=>!x||x==='.'||x==='..'||
      INVALID_WINDOWS_SEGMENT.test(x)||RESERVED_WINDOWS_DEVICE.test(x)||/[. ]$/.test(x)||
      ['.git','.ssh','.aws','appdata','windows','system32','node_modules','terminal-queue'].includes(x.toLowerCase()))||
    typeof action.purpose!=='string'||!action.purpose.trim()||action.purpose.length>240||
    (['workspace.write','workspace.patch'].includes(action.type) && (typeof action.content!=='string'||Buffer.byteLength(action.content,'utf8')>6000))||
    (action.type==='workspace.patch'&&(typeof action.find!=='string'||!action.find||Buffer.byteLength(action.find,'utf8')>6000))||
    (action.type==='workspace.test'&&!['node-syntax','python-syntax','git-diff-check'].includes(action.runner||''))) throw Error('Invalid scoped Relay action')
  // Never spread caller-controlled properties after trusted envelope fields:
  // a malformed IPC object could otherwise replace the checked id/version.
  return {
    version:1,id,type:action.type,root:action.root,path:action.path,purpose:action.purpose,
    ...(['workspace.write','workspace.patch'].includes(action.type) ? {content:action.content} : {}),
    ...(action.type==='workspace.patch' ? {find:action.find} : {}),
    ...(action.type==='workspace.test' ? {runner:action.runner} : {}),
  }
}
export class GitHubRelayClient {
  private async api(args:string[], input?:string):Promise<unknown> {
    if(input===undefined) {
      const r=await exec('gh',['api',...args],{timeout:20000,windowsHide:true,maxBuffer:250000})
      return JSON.parse(r.stdout)
    }
    return await new Promise((resolve,reject)=>{
      const p=spawn('gh',['api',...args],{windowsHide:true,stdio:['pipe','pipe','pipe']})
      let stdout='',stderr=''
      const timer=setTimeout(()=>p.kill(),20000)
      p.stdout.on('data',b=>{stdout+=String(b);if(stdout.length>250000)p.kill()})
      p.stderr.on('data',b=>{stderr+=String(b);if(stderr.length>10000)p.kill()})
      p.once('error',err=>{clearTimeout(timer);reject(err)})
      p.once('close',code=>{
        clearTimeout(timer)
        if(code!==0) {
          reject(new Error('gh api failed: '+stderr.slice(0,450)))
          return
        }
        // An unexpectedly empty/malformed gh response must reject the
        // request, not throw from an EventEmitter callback and crash Electron.
        try { resolve(JSON.parse(stdout)) }
        catch { reject(new Error('gh api returned invalid JSON')) }
      })
      // gh may exit before consuming the JSON request (for example EPIPE).
      // An unhandled stdin error would otherwise terminate Electron.
      p.stdin.once('error',()=>{
        clearTimeout(timer)
        p.kill()
        reject(new Error('gh api request input failed'))
      })
      p.stdin.end(input)
    })
  }
  private path(p:string,read=false):string {
    if(!/^[A-Za-z0-9_./-]+$/.test(p)||p.includes('..'))throw Error('Invalid relay path')
    return '/repos/'+RELAY_REPO+'/contents/'+p+(read?'?ref='+RELAY_BRANCH:'')
  }
  async readJson(path:string):Promise<unknown|null> {
    let file:unknown
    try{file=await this.api([this.path(path,true)])}
    catch(e){if(/404|Not Found/i.test(String(e)))return null;throw Error('Cannot read private Relay: check gh auth/login and network')}
    const x=file as {encoding?:string;content?:string}
    if(x?.encoding!=='base64'||typeof x.content!=='string'||x.content.length>150000)throw Error('Invalid Relay file')
    return JSON.parse(Buffer.from(x.content.replace(/\s/g,''),'base64').toString('utf8'))
  }
  async enqueue(action:WorkspaceAction):Promise<{id:string}> {
    const id='nexus-'+randomUUID()
    const request=buildRelayRequest(action,id)
    await this.api(['--method','PUT',this.path('terminal-queue/requests/'+id+'.json'),'--input','-'],
      JSON.stringify({message:'NEXUS Relay request '+id,branch:RELAY_BRANCH,
        content:Buffer.from(JSON.stringify(request)).toString('base64')}))
    return {id}
  }
  async receipt(id:string):Promise<RelayReceipt|null> {
    if(!ID_RE.test(id))throw Error('Invalid request ID')
    const r=await this.readJson('terminal-queue/results/'+id+'.json')
    if(r===null)return null
    const value=r as RelayReceipt
    if(!value||value.id!==id||typeof value.status!=='string')throw Error('Invalid or mismatched receipt')
    return value
  }
  async plan(jobId:string):Promise<unknown|null> {
    if(!ID_RE.test(jobId))throw Error('Invalid job ID')
    return this.readJson('nexus-harness/plans/'+jobId+'.json')
  }
  async report(jobId:string,roleId:string):Promise<unknown|null> {
    if(!ID_RE.test(jobId)||!/^(orchestrator|worker-[0-9]{2})$/.test(roleId))throw Error('Invalid report identity')
    return this.readJson('nexus-harness/reports/'+jobId+'/'+roleId+'.json')
  }
}
