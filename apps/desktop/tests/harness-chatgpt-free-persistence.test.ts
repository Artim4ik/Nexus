import {describe,it,expect} from 'vitest'
import {mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {ChatGptFreeHarness} from '../electron/chatgpt-free/harness'
import type {GitHubRelayClient} from '../electron/chatgpt-free/relay-client'

describe('NEXUS ChatGPT Free durable session registry',()=>{
 it('creates dedicated workspace, resumes after restart, and needs real reports + final review',async()=>{
   const root=mkdtempSync(join(tmpdir(),'nexus-chatfree-'))
   try {
     const file=join(root,'chat-free-jobs.json')
     const responses=new Map<string,unknown>()
     let coordinatorPlan:unknown=null
     const relay={plan:async (_job:string)=>coordinatorPlan,report:async (_job:string,role:string)=>responses.get(role)??null} as unknown as GitHubRelayClient
     const store=new ChatGptFreeHarness(file,relay)
     let job=store.create({title:'Fix game',goal:'Verify actual results',projectRoot:root,createFolder:true,workerCount:2})
     expect(existsSync(job.workspacePath)).toBe(true)
     expect(job.workers).toHaveLength(3)
     expect(job.status).toBe('waiting_for_chats')
     const reopened=new ChatGptFreeHarness(file,relay)
     expect(reopened.list().map(j=>j.id)).toEqual([job.id])
     for(const w of job.workers)job=reopened.bind(job.id,w.id,'https://chatgpt.com/c/'+w.id.padEnd(12,'a'))
     expect(job.status).toBe('waiting_for_plan')
     coordinatorPlan={version:1,job_id:job.id,assignments:[
       {worker_id:'worker-01',title:'Implement',instructions:'Modify module A',acceptance:['Test A passes']},
       {worker_id:'worker-02',title:'QA',instructions:'Test module A',acceptance:['CI passes']},
     ]}
     job=await reopened.refresh(job.id)
     expect(job.pendingPlan?.assignments).toHaveLength(2)
     expect(job.workers[1]?.assignment).toBeUndefined()
     job=reopened.approvePlan(job.id)
     expect(job.approvedPlan).toBeDefined()
     responses.set('worker-01',{version:1,job_id:job.id,worker_id:'worker-01',status:'completed',summary:'Report one',
       evidence:['https://github.com/Artim4ik/Nexus/pull/1']})
     job=await reopened.refresh(job.id)
     expect(job.workers.find(w=>w.id==='worker-01')?.state).toBe('reported')
     expect(()=>reopened.finish(job.id)).toThrow()
     job=reopened.verify(job.id,'worker-01')
     expect(job.status).toBe('waiting_for_workers')
     responses.set('worker-02',{version:1,job_id:job.id,worker_id:'worker-02',status:'completed',summary:'Report two',
       evidence:['https://github.com/Artim4ik/Nexus/pull/2']})
     job=await reopened.refresh(job.id)
     reopened.verify(job.id,'worker-02')
     responses.set('orchestrator',{version:1,job_id:job.id,worker_id:'orchestrator',status:'completed',
       summary:'Integrated all verified work',evidence:['https://github.com/Artim4ik/Nexus/pull/3']})
     job=await reopened.refresh(job.id)
     expect(job.status).toBe('ready_for_final_review')
     job=reopened.finish(job.id)
     expect(job.status).toBe('complete')
     expect(new ChatGptFreeHarness(file,relay).get(job.id).status).toBe('complete')
   }finally {rmSync(root,{recursive:true,force:true})}
 })
 it('rejects chat URL duplication across independently identified roles',()=>{
   const root=mkdtempSync(join(tmpdir(),'nexus-chatfree-'))
   try{
     const store=new ChatGptFreeHarness(join(root,'jobs.json'))
     const job=store.create({title:'x',goal:'y',projectRoot:root,createFolder:false,workerCount:1})
     store.bind(job.id,'worker-01','https://chatgpt.com/c/12345678')
     expect(()=>store.bind(job.id,'orchestrator','https://chatgpt.com/c/12345678')).toThrow()
   }finally {rmSync(root,{recursive:true,force:true})}
 })
})
