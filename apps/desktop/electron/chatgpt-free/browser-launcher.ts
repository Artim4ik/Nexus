/**
 * User-initiated Windows launcher for ChatGPT Free DRAFT links.
 *
 * A real GitHub Terminal Relay receipt previously confirmed that Windows
 * Start-Process opened five chatgpt.com/?q=... prompt URLs. That test did
 * NOT verify message submission, conversations IDs or autonomous agents.
 *
 * This narrowly scoped launcher may only open prompt drafts from NEXUS jobs.
 * It never clicks Send, reads cookies, scrapes ChatGPT, or claims execution.
 */
import { spawn } from 'node:child_process'
import type { ChatHarnessJob } from './protocol.js'
import { buildChatRolePrompt } from './protocol.js'

const MAX_DRAFT_URL = 16000

export type DraftBatch = 'coordinator' | 'workers'
export interface DraftLink { roleId: string; url: string }

/** Encode *all* PowerShell-significant input, including apostrophes. */
export function chatGptDraftUrl(prompt: string): string {
  if (!prompt.trim()) throw Error('Empty ChatGPT role prompt')
  const encoded = encodeURIComponent(prompt).replace(/'/g, '%27')
  const url = 'https://chatgpt.com/?q=' + encoded
  if (url.length > MAX_DRAFT_URL) {
    throw Error('ChatGPT role prompt exceeds safe draft URL length; use manual copy/paste')
  }
  return url
}

/**
 * A worker may not receive an unapproved assignment. Already linked chats
 * are not replaced or treated as new identities.
 */
export function draftLinksForJob(job: ChatHarnessJob, batch: DraftBatch): DraftLink[] {
  if (batch !== 'coordinator' && batch !== 'workers') throw Error('Unsupported ChatGPT draft batch')
  if (batch === 'workers' && !job.approvedPlan) {
    throw Error('Approve the coordinator plan before opening worker drafts')
  }
  const selected = job.workers.filter(worker =>
    (batch === 'coordinator' ? worker.role === 'orchestrator' : worker.role === 'worker') &&
    !worker.chatUrl,
  )
  if (selected.length > 20) throw Error('Exceeded maximum 20 ChatGPT Free workers')
  return selected.map(worker => ({
    roleId: worker.id,
    url: chatGptDraftUrl(buildChatRolePrompt(job, worker.id)),
  }))
}

/**
 * Produce one PowerShell line fed over stdin, not an interpolated shell
 * command-line argument. Every URL comes from the fixed chatgpt.com host
 * and a percent-encoded prompt, never arbitrary user commands.
 */
export function buildChatGptPowerShellScript(links: readonly DraftLink[]): string {
  if (!links.length || links.length > 20) throw Error('Expected 1-20 ChatGPT draft URLs')
  const urls = links.map(({ url }) => {
    if (!/^https:\/\/chatgpt\.com\/\?q=[A-Za-z0-9_.!~*%()\-]+$/.test(url) ||
        url.length > MAX_DRAFT_URL) {
      throw Error('Invalid ChatGPT draft URL')
    }
    return "'" + url + "'"
  })
  return "$ErrorActionPreference='Stop'; $urls=@(" + urls.join(',') +
    "); $opened=0; foreach ($url in $urls) { Start-Process -FilePath $url -ErrorAction Stop; $opened++; Start-Sleep -Milliseconds 400 }; Write-Output ('opened:' + $opened)"
}

export async function openChatGptDraftsInPowerShell(
  links: readonly DraftLink[],
): Promise<{ opened: number; roles: string[]; submitted: false }> {
  if (process.platform !== 'win32') throw Error('PowerShell ChatGPT draft launcher requires Windows')
  if (!links.length) return { opened: 0, roles: [], submitted: false }
  const script = buildChatGptPowerShellScript(links)
  // -Command - reads one bounded, controlled script from stdin. User task text
  // is URL-encoded and cannot become shell arguments or PowerShell statements.
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn('powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'],
      { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let stderrLength = 0
    const timer = setTimeout(() => {
      child.kill()
      reject(Error('PowerShell ChatGPT launcher timed out'))
    }, 90000)
    child.stdout.on('data', chunk => {
      out += String(chunk)
      if (out.length > 2048) child.kill()
    })
    // Never log stderr: it can contain private prompt URLs.
    child.stderr.on('data', chunk => {
      stderrLength += String(chunk).length
      if (stderrLength > 2048) child.kill()
    })
    child.once('error', () => {
      clearTimeout(timer)
      reject(Error('PowerShell could not start; confirm Windows PowerShell is installed'))
    })
    child.once('close', code => {
      clearTimeout(timer)
      if (code !== 0) reject(Error('Windows could not open the requested ChatGPT draft links'))
      else resolve(out)
    })
    child.stdin.end(script + '\n')
  })
  const match = /^opened:(\d+)$/m.exec(stdout)
  const opened = match ? Number(match[1]) : 0
  if (opened !== links.length) throw Error('Windows launcher did not confirm all draft openings')
  return { opened, roles: links.map(link => link.roleId), submitted: false }
}
