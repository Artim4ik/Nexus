import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, rmSync, rmdirSync } from 'node:fs'
import { dirname, join, relative, isAbsolute } from 'node:path'
import { safeChatUrl } from './protocol.js'
import { randomUUID } from 'node:crypto'
import {
  createHarnessJob, deriveHarnessState, withRoleChat, withWorkerReport, verifyWorker, acceptFinal,
  validateWorkerReport, validateHarnessPlan, stageHarnessPlan, approveHarnessPlan, type ChatHarnessJob,
} from './protocol.js'
import { GitHubRelayClient } from './relay-client.js'

/** Detect traversal on both POSIX and Windows; Windows relative() emits a single backslash. */
export function escapesProjectRoot(relativePath: string): boolean {
  return relativePath === '..' || relativePath.startsWith('../') || relativePath.startsWith('..\\') || isAbsolute(relativePath)
}

/** Local durable coordinator. File does not store ChatGPT passwords/cookies. */
export class ChatGptFreeHarness {
  constructor(private readonly storageFile:string,
    private readonly relay=new GitHubRelayClient()) {}

  /** A filesystem mutex spans the full read/validate/write transaction, not just rename.
   * Fail closed on contention: never steal a possibly live lock or silently drop a write.
   * An orphaned lock requires explicit operator recovery after checking the holder.
   */
  private transaction<T>(transform:(jobs:ChatHarnessJob[])=>{jobs:ChatHarnessJob[];result:T}, onFailure?:()=>void):T {
    mkdirSync(dirname(this.storageFile),{recursive:true})
    const lock=this.storageFile+'.lock'
    try {
      mkdirSync(lock)
    } catch (error) {
      throw new Error('ChatGPT harness storage is locked; retry after the active coordinator finishes or investigate an orphaned lock', {cause:error})
    }
    try {
      const {jobs,result}=transform(this.load())
      this.save(jobs)
      return result
    } catch (error) {
      // Only rollback before a successful save; lock-release errors occur in finally.
      // Preserve the original failure if cleanup also fails, so callers can investigate.
      try { onFailure?.() } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Harness transaction and rollback both failed')
      }
      throw error
    } finally {
      rmdirSync(lock)
    }
  }
  private update(id:string, transform:(job:ChatHarnessJob)=>ChatHarnessJob):ChatHarnessJob {
    return this.transaction(jobs=>{
      const idx=jobs.findIndex(j=>j.id===id)
      if(idx<0)throw Error('Unknown job')
      const changed=transform(jobs[idx])
      const updated={...changed,status:deriveHarnessState(changed),updatedAt:new Date().toISOString()}
      jobs[idx]=updated
      return {jobs,result:updated}
    })
  }
  private load():ChatHarnessJob[] {
    if(!existsSync(this.storageFile))return []
    const file=JSON.parse(readFileSync(this.storageFile,'utf8')) as unknown
    if(!Array.isArray(file))throw Error('Invalid NEXUS ChatGPT harness storage')
    return file as ChatHarnessJob[]
  }
  private save(jobs:ChatHarnessJob[]):void {
    mkdirSync(dirname(this.storageFile),{recursive:true})
    const tmp=this.storageFile+'.'+process.pid+'.'+randomUUID()+'.tmp'
    try {
      writeFileSync(tmp,JSON.stringify(jobs,null,2),{encoding:'utf8',mode:0o600,flag:'wx'})
      renameSync(tmp,this.storageFile)
    } finally {
      rmSync(tmp,{force:true})
    }
  }
  list():ChatHarnessJob[]{return this.load()}
  get(id:string):ChatHarnessJob {
    const job=this.load().find(j=>j.id===id)
    if(!job)throw Error('Unknown ChatGPT harness job')
    return job
  }
  create(input:{title:string;goal:string;projectRoot:string;createFolder:boolean;workerCount:number}):ChatHarnessJob {
    const root=realpathSync(input.projectRoot)
    const id='job-'+randomUUID()
    // Preserve PR #77: validate before any filesystem workspace side effects.
    const validatedJob=createHarnessJob(id,input.title,input.goal,root,root,input.workerCount)
    let createdWorkspace: string | undefined
    return this.transaction(jobs=>{
      // Acquire the storage mutex before creating task directories: a rejected
      // concurrent create must not leave an untracked workspace behind.
      let workspace=root
      if(input.createFolder){
        const taskBase=join(root,'NEXUS-ChatGPT-Tasks')
        if(existsSync(taskBase)){
          const preexisting=realpathSync(taskBase)
          const preRel=relative(root,preexisting)
          if (escapesProjectRoot(preRel)) {
            throw Error('NEXUS task directory redirects outside the selected project')
          }
        }
        workspace=join(taskBase,id)
        mkdirSync(workspace,{recursive:true})
        createdWorkspace=workspace
        const canonical=realpathSync(workspace)
        const rel=relative(root,canonical)
        if (escapesProjectRoot(rel)) {
          throw Error('Task workspace symlink/junction escapes selected project root')
        }
        workspace=canonical
      }
      const job={...validatedJob,workspacePath:workspace}
      return {jobs:[...jobs,job],result:job}
    },()=>{
      // UUID workspace belongs solely to this uncommitted create. Do not remove
      // the shared task base or a workspace after a successful durable save.
      if(createdWorkspace) rmSync(createdWorkspace,{recursive:true,force:true})
    })
  }
  bind(id:string,roleId:string,url:string):ChatHarnessJob {
    const canonicalUrl=safeChatUrl(url)
    return this.update(id,job=>{
      if(job.workers.some(w=>w.id!==roleId && w.chatUrl===canonicalUrl))
        throw Error('One ChatGPT conversation cannot impersonate two worker identities')
      return withRoleChat(job,roleId,canonicalUrl)
    })
  }
  approvePlan(id:string):ChatHarnessJob {
    return this.update(id,approveHarnessPlan)
  }
  async refresh(id:string):Promise<ChatHarnessJob> {
    // A plan fetched for one coordinator conversation must never be staged
    // after that identity is replaced (or before a coordinator is linked).
    const requestedCoordinatorChat=this.get(id).workers.find(w=>w.role==='orchestrator')?.chatUrl
    const incoming=requestedCoordinatorChat ? await this.relay.plan(id) : null
    // Relay reads are asynchronous. Reload after each await: a user may bind
    // a chat, approve a plan, or verify a worker while the request is pending.
    // Saving the stale pre-await snapshot would erase that durable action.
    let job=this.get(id)
    if(incoming!==null && job.workers.find(w=>w.role==='orchestrator')?.chatUrl===requestedCoordinatorChat){
      const plan=validateHarnessPlan(incoming,job)
      const accepted=job.approvedPlan && JSON.stringify(job.approvedPlan)===JSON.stringify(plan)
      const pending=job.pendingPlan && JSON.stringify(job.pendingPlan)===JSON.stringify(plan)
      // A changed Relay file is untrusted: never revoke a human-approved
      // plan or its assignments merely because the published plan changed.
      // A new plan requires a new job and a fresh human approval.
      if(!accepted&&!pending&&!job.approvedPlan)job=this.update(id,current=>{
        if(current.workers.find(w=>w.role==='orchestrator')?.chatUrl!==requestedCoordinatorChat)return current
        const validated=validateHarnessPlan(incoming,current)
        if(current.approvedPlan && JSON.stringify(current.approvedPlan)===JSON.stringify(validated))return current
        if(current.pendingPlan && JSON.stringify(current.pendingPlan)===JSON.stringify(validated))return current
        if(current.approvedPlan)return current
        return stageHarnessPlan(current,validated)
      })
    }
    for(const roleId of job.workers.map(w=>w.id)){
      let worker=job.workers.find(w=>w.id===roleId)
      if(!worker?.chatUrl)continue
      if(worker.role==='worker'&&!job.approvedPlan)continue
      const requestedChatUrl=worker.chatUrl
      const raw=await this.relay.report(id,roleId)
      job=this.get(id)
      worker=job.workers.find(w=>w.id===roleId)
      // Authorization and binding may have changed during the Relay request.
      if(!worker?.chatUrl || worker.chatUrl!==requestedChatUrl)continue
      if(worker.role==='worker'&&!job.approvedPlan)continue
      if(raw===null)continue
      const report=validateWorkerReport(raw,job,roleId)
      const same=worker.report && JSON.stringify(worker.report)===JSON.stringify(report)
      if(same)continue
      job=this.update(id,current=>{
        const latest=current.workers.find(w=>w.id===roleId)
        if(!latest?.chatUrl || latest.chatUrl!==requestedChatUrl || (latest.role==='worker'&&!current.approvedPlan))return current
        const checked=validateWorkerReport(raw,current,roleId)
        if(latest.report && JSON.stringify(latest.report)===JSON.stringify(checked))return current
        return withWorkerReport(current,roleId,checked)
      })
    }
    return this.get(id)
  }
  verify(id:string,roleId:string):ChatHarnessJob {
    return this.update(id,job=>verifyWorker(job,roleId))
  }
  finish(id:string):ChatHarnessJob {return this.update(id,acceptFinal)}
}
