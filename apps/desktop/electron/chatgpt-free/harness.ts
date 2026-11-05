import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, rmSync } from 'node:fs'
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
  private replace(job:ChatHarnessJob):ChatHarnessJob {
    const jobs=this.load()
    const idx=jobs.findIndex(j=>j.id===job.id)
    if(idx<0)throw Error('Unknown job')
    const updated={...job,status:deriveHarnessState(job),updatedAt:new Date().toISOString()}
    jobs[idx]=updated;this.save(jobs);return updated
  }
  create(input:{title:string;goal:string;projectRoot:string;createFolder:boolean;workerCount:number}):ChatHarnessJob {
    const root=realpathSync(input.projectRoot)
    const id='job-'+randomUUID()
    // Validate the requested 1–20 workers and required fields BEFORE mkdir.
    // Otherwise an invalid job leaves an orphaned task directory on disk.
    const validatedJob=createHarnessJob(id,input.title,input.goal,root,root,input.workerCount)
    let workspace=root
    if(input.createFolder){
      const taskBase=join(root,'NEXUS-ChatGPT-Tasks')
      // Reject a pre-existing junction/symlink before mkdir writes anything.
      if(existsSync(taskBase)){
        const preexisting=realpathSync(taskBase)
        const preRel=relative(root,preexisting)
        if (escapesProjectRoot(preRel)) {
          throw Error('NEXUS task directory redirects outside the selected project')
        }
      }
      workspace=join(taskBase,id)
      mkdirSync(workspace,{recursive:true})
      const canonical=realpathSync(workspace)
      const rel=relative(root,canonical)
      if (escapesProjectRoot(rel)) {
        throw Error('Task workspace symlink/junction escapes selected project root')
      }
      workspace=canonical
    }
    const job={...validatedJob,workspacePath:workspace}
    this.save([...this.load(),job])
    return job
  }
  bind(id:string,roleId:string,url:string):ChatHarnessJob {
    const job=this.get(id)
    const canonicalUrl = safeChatUrl(url)
    if(job.workers.some(w=>w.id!==roleId && w.chatUrl===canonicalUrl))
      throw Error('One ChatGPT conversation cannot impersonate two worker identities')
    return this.replace(withRoleChat(job,roleId,url))
  }
  approvePlan(id:string):ChatHarnessJob {
    return this.replace(approveHarnessPlan(this.get(id)))
  }
  async refresh(id:string):Promise<ChatHarnessJob> {
    const incoming=await this.relay.plan(id)
    // Relay reads are asynchronous. Reload after each await: a user may bind
    // a chat, approve a plan, or verify a worker while the request is pending.
    // Saving the stale pre-await snapshot would erase that durable action.
    let job=this.get(id)
    if(incoming!==null){
      const plan=validateHarnessPlan(incoming,job)
      const accepted=job.approvedPlan && JSON.stringify(job.approvedPlan)===JSON.stringify(plan)
      const pending=job.pendingPlan && JSON.stringify(job.pendingPlan)===JSON.stringify(plan)
      if(!accepted&&!pending)job=this.replace(stageHarnessPlan(job,plan))
    }
    for(const roleId of job.workers.map(w=>w.id)){
      let worker=job.workers.find(w=>w.id===roleId)
      if(!worker?.chatUrl)continue
      if(worker.role==='worker'&&!job.approvedPlan)continue
      const raw=await this.relay.report(id,roleId)
      job=this.get(id)
      worker=job.workers.find(w=>w.id===roleId)
      // Authorization and binding may have changed during the Relay request.
      if(!worker?.chatUrl)continue
      if(worker.role==='worker'&&!job.approvedPlan)continue
      if(raw===null)continue
      const report=validateWorkerReport(raw,job,roleId)
      const same=worker.report && JSON.stringify(worker.report)===JSON.stringify(report)
      if(same)continue
      job=this.replace(withWorkerReport(job,roleId,report))
    }
    return this.replace(this.get(id))
  }
  verify(id:string,roleId:string):ChatHarnessJob {
    return this.replace(verifyWorker(this.get(id),roleId))
  }
  finish(id:string):ChatHarnessJob {return this.replace(acceptFinal(this.get(id)))}
}
