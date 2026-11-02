import {describe,it,expect} from 'vitest'
import {createHarnessJob,validateHarnessPlan,stageHarnessPlan,approveHarnessPlan,withWorkerReport,buildChatRolePrompt}
  from '../electron/chatgpt-free/protocol'

const make=()=>createHarnessJob('job-12345678','A project','A working program','X','X',2)
const input={
  version:1,job_id:'job-12345678',assignments:[
    {worker_id:'worker-01',title:'Architecture',instructions:'Design module A',acceptance:['Verified interface']},
    {worker_id:'worker-02',title:'QA',instructions:'Independently test module A',acceptance:['Real passing tests']},
  ],
}
describe('ChatGPT Free coordinator work plan security',()=>{
 it('requires 1:1 role assignment, no duplicates or misattributed plans',()=>{
   expect(validateHarnessPlan(input,make()).assignments).toHaveLength(2)
   expect(()=>validateHarnessPlan({...input,job_id:'wrong'},make())).toThrow()
   expect(()=>validateHarnessPlan({...input,assignments:[input.assignments[0],input.assignments[0]]},make())).toThrow()
   expect(()=>validateHarnessPlan({...input,assignments:input.assignments.slice(0,1)},make())).toThrow()
 })
 it('does not silently authorize or dispatch untrusted assignments',()=>{
   let job=stageHarnessPlan(make(),validateHarnessPlan(input,make()))
   expect(job.pendingPlan).toBeDefined()
   expect(job.workers.find(w=>w.id==='worker-01')?.assignment).toBeUndefined()
   job=approveHarnessPlan(job)
   expect(job.approvedPlan).toBeDefined()
   expect(job.pendingPlan).toBeUndefined()
   expect(buildChatRolePrompt(job,'worker-01')).toContain('Design module A')
   expect(buildChatRolePrompt(job,'orchestrator')).toContain('nexus-harness/plans/job-12345678.json')
 })
 it('rejects reassigning an already reporting worker',()=>{
   let job=approveHarnessPlan(stageHarnessPlan(make(),validateHarnessPlan(input,make())))
   job=withWorkerReport(job,'worker-01',{
     version:1,job_id:job.id,worker_id:'worker-01',status:'completed',summary:'Done with proof',
     evidence:['https://github.com/Artim4ik/Nexus/pull/12'],
   })
   expect(()=>stageHarnessPlan(job,validateHarnessPlan(input,job))).toThrow()
 })
})
