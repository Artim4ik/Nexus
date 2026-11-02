import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  buildChatGptPowerShellScript, chatGptDraftUrl, draftLinksForJob,
} from '../electron/chatgpt-free/browser-launcher'
import {
  createHarnessJob, approveHarnessPlan, stageHarnessPlan, withRoleChat,
} from '../electron/chatgpt-free/protocol'

function createJob(workers=2) {
  return createHarnessJob('job-powershell-1234','Test NEXUS job','Build game without importing secrets',
    'C:\\NEXUS Project','C:\\NEXUS Project',workers)
}
function approvedJob(workers=2) {
  const job=createJob(workers)
  const plan = {version:1 as const,job_id:job.id,
    assignments:job.workers.filter(w=>w.role==='worker').map(w=>({
      worker_id:w.id,title:'Scoped review',instructions:'Inspect only assigned scope',
      acceptance:['Real GitHub evidence'],
    }))}
  return approveHarnessPlan(stageHarnessPlan(job,plan))
}

describe('ChatGPT Free Windows PowerShell draft opening (NOT autonomous work)',()=>{
  it('allows the coordinator before plan approval, but blocks workers',()=>{
    const job=createJob()
    expect(draftLinksForJob(job,'coordinator')).toHaveLength(1)
    expect(()=>draftLinksForJob(job,'workers')).toThrow('Approve the coordinator plan')
    expect(()=>draftLinksForJob(job,'all')).toThrow('Approve the coordinator plan')
  })
  it('opens all 20 approved roles and coordinator, without claiming chat execution',()=>{
    const links=draftLinksForJob(approvedJob(20),'all')
    expect(links).toHaveLength(21)
    expect(links[0]?.roleId).toBe('orchestrator')
    expect(links.every(x=>x.url.startsWith('https://chatgpt.com/?q='))).toBe(true)
    const script=buildChatGptPowerShellScript(links)
    expect(script).toContain('Start-Process -FilePath $url')
    expect(script).not.toContain('Invoke-Expression')
    expect(script).not.toContain('-ExecutionPolicy Bypass')
  })
  it('reopens already linked chat URLs instead of creating duplicate identities',()=>{
    const job=approvedJob(2)
    const linked=withRoleChat(job,'worker-01','https://chatgpt.com/c/12345678-1234-1234-1234-123456789abc')
    const links=draftLinksForJob(linked,'workers')
    expect(links[0]?.url).toBe('https://chatgpt.com/c/12345678-1234-1234-1234-123456789abc')
    expect(links[1]?.url).toContain('?q=')
    expect(buildChatGptPowerShellScript(links)).toContain('Start-Process')
  })
  it('percent encodes shell metacharacters and rejects other domains',()=>{
    const link=chatGptDraftUrl("hey'; Start-Process https://evil.example/x")
    expect(link).not.toContain("hey'")
    expect(link).toContain('%27')
    const script=buildChatGptPowerShellScript([{roleId:'orchestrator',url:link}])
    expect(script).not.toContain("Start-Process https://evil")
    expect(()=>buildChatGptPowerShellScript([
      {roleId:'orchestrator',url:'https://evil.example'}
    ])).toThrow('Invalid or unsafe')
  })
  it('refuses probable credentials and oversized private prompts in URLs',()=>{
    expect(()=>chatGptDraftUrl('token: abcdefghijklmnopqrstuvwxyz09876543210')).toThrow('access credential')
    expect(()=>chatGptDraftUrl('review scope '.repeat(3000))).toThrow('too long')
  })
  it('only exposes a user-click action and never claims a submitted prompt',()=>{
    const panel=readFileSync(new URL('../src/components/ChatGptFreeHarness.tsx',import.meta.url),'utf8')
    const main=readFileSync(new URL('../electron/main/index.ts',import.meta.url),'utf8')
    expect(panel).toContain("openBatch('all')")
    expect(panel).toContain("harness.chatgpt.autoOpenDrafts")
    expect(panel).toContain("openDraftBatch(j.id,'coordinator')")
    expect(panel).toContain("openDraftBatch(job.id,'all')")
    expect(panel).toContain("!job.approvedPlan")
    expect(panel).toContain('Opening tabs does not send prompts')
    expect(main).toContain("ipcMain.handle('chatgpt:harness:openDraftBatch'")
    expect(main).toContain('openChatGptDraftsInPowerShell(links)')
  })
})
