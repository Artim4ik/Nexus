import { describe, expect, it } from 'vitest'
import {
 createHarnessJob, withRoleChat, withWorkerReport, verifyWorker, acceptFinal,
 validateWorkerReport, safeChatUrl, buildChatRolePrompt, stageHarnessPlan, approveHarnessPlan, validateHarnessPlan,
} from '../electron/chatgpt-free/protocol'

const make=()=>createHarnessJob('job-12345678','Roblox task','Fix and verify game','C:/Users/A/Project',
  'C:/Users/A/Project/NEXUS-ChatGPT-Tasks/job-12345678',3,'2026-11-02T12:00:00Z')
const report=(who:string)=>({
 version:1 as const,job_id:'job-12345678',worker_id:who,status:'completed' as const,
 summary:'Verified changes are included',evidence:['https://github.com/Artim4ik/Nexus/pull/42'],
})
describe('ChatGPT Free NEXUS coordinator',()=>{
 it('stores one master and exactly the requested bounded worker count',()=>{
   expect(make().workers.map(w=>w.id)).toEqual(['orchestrator','worker-01','worker-02','worker-03'])
   expect(()=>createHarnessJob('job-87654321','x','y','z','z',21)).toThrow()
 })
 it('accepts only real chatgpt.com conversation URLs and excludes queries/cookies',()=>{
   expect(safeChatUrl('https://chatgpt.com/c/12345678-abcd')).toBe('https://chatgpt.com/c/12345678-abcd')
   for(const bad of ['https://chatgpt.com.evil.org/c/12345678','https://evil.org/c/12345678',
     'https://chatgpt.com/?q=prompt','https://chatgpt.com/c/12345678?token=secret',
     'javascript:alert(1)','https://chatgpt.com/'])expect(()=>safeChatUrl(bad)).toThrow()
 })
 it('cannot fake worker completion by opening / linking chats',()=>{
   let job=make()
   for(const w of job.workers)job=withRoleChat(job,w.id,'https://chatgpt.com/c/'+w.id.padEnd(12,'1'))
   expect(job.status).toBe('waiting_for_plan')
   expect(()=>acceptFinal(job)).toThrow()
 })
 it('checks report identity; self-reported success is not verified',()=>{
   let job=make()
   for(const w of job.workers)job=withRoleChat(job,w.id,'https://chatgpt.com/c/'+w.id.padEnd(12,'1'))
   expect(()=>validateWorkerReport({...report('worker-02'),worker_id:'worker-03'},job,'worker-02')).toThrow()
   job=approveHarnessPlan(stageHarnessPlan(job,validateHarnessPlan({
     version:1,job_id:job.id,assignments:job.workers.filter(w=>w.role==='worker')
       .map(w=>({worker_id:w.id,title:w.id,instructions:'Work on an isolated part of the project',acceptance:['real checks']})),
   },job)))
   for(const w of job.workers.filter(w=>w.role==='worker')){
     job=withWorkerReport(job,w.id,validateWorkerReport(report(w.id),job,w.id))
     expect(job.workers.find(x=>x.id===w.id)?.state).toBe('reported')
     job=verifyWorker(job,w.id)
   }
   expect(job.status).toBe('ready_for_final_review')
   expect(()=>acceptFinal(job)).toThrow('final orchestrator')
   job=withWorkerReport(job,'orchestrator',validateWorkerReport(report('orchestrator'),job,'orchestrator'))
   job=acceptFinal(job)
   expect(job.status).toBe('complete')
 })
 it('rejects blocked worker and reports without evidence',()=>{
   let job=make()
   job=approveHarnessPlan(stageHarnessPlan(job,validateHarnessPlan({
     version:1,job_id:job.id,assignments:job.workers.filter(w=>w.role==='worker')
       .map(w=>({worker_id:w.id,title:w.id,instructions:'Scoped task',acceptance:['Observed test result']})),
   },job)))
   job=withWorkerReport(job,'worker-01',{...report('worker-01'),status:'blocked'})
   expect(()=>verifyWorker(job,'worker-01')).toThrow()
   job=withWorkerReport(job,'worker-01',{...report('worker-01'),evidence:[]})
   expect(()=>verifyWorker(job,'worker-01')).toThrow()
 })
 it('requires measurable non-empty acceptance criteria for every worker',()=>{
   const job=make()
   const assignments=job.workers.filter(w=>w.role==='worker')
     .map(w=>({worker_id:w.id,title:w.id,instructions:'Scoped task',acceptance:['Real test']}))
   expect(()=>validateHarnessPlan({version:1,job_id:job.id,
     assignments:assignments.map((a,i)=>i===0?{...a,acceptance:[]}:a)},job)).toThrow()
   expect(()=>validateHarnessPlan({version:1,job_id:job.id,
     assignments:assignments.map((a,i)=>i===0?{...a,acceptance:['  ']}:a)},job)).toThrow()
 })
 it('rejects premature worker reports without preventing a later plan approval',()=>{
   let job=make()
   expect(()=>withWorkerReport(job,'worker-01',report('worker-01'))).toThrow(/approved coordinator plan/)
   job=approveHarnessPlan(stageHarnessPlan(job,validateHarnessPlan({
     version:1,job_id:job.id,assignments:job.workers.filter(w=>w.role==='worker')
       .map(w=>({worker_id:w.id,title:w.id,instructions:'Scoped task',acceptance:['Observed test result']})),
   },job)))
   expect(withWorkerReport(job,'worker-01',report('worker-01')).workers[1]?.state).toBe('reported')
 })
 it('produces role prompts with real GitHub request/report protocol, not fake chat creation',()=>{
   const prompt=buildChatRolePrompt(make(),'orchestrator')
   expect(prompt).toContain('chat-terminal-queue')
   expect(prompt).toContain('nexus-harness/reports/job-12345678/orchestrator.json')
   expect(prompt).toContain('Do not declare the project finished')
   expect(prompt).toContain('NOT a background daemon')
 })
})
