/**
 * User-activated Windows launcher for ChatGPT Free browser tabs.
 *
 * The project's approved Windows Relay opened five prompt URLs in a past run
 * (exit_code=0); message submission and chat creation were not verified.
 * This code likewise NEVER claims messages were sent or chats became agents.
 */
import { spawn } from 'node:child_process'
import type { ChatHarnessJob } from './protocol.js'
import { buildChatRolePrompt, safeChatUrl } from './protocol.js'

const MAX_LINK_LENGTH = 16000
export type DraftBatch = 'coordinator' | 'workers' | 'all'
export interface DraftLink { roleId: string; url: string }

export function chatGptDraftUrl(prompt: string): string {
  if (!prompt.trim()) throw Error('Empty ChatGPT role prompt')
  // URL query text is recorded in browser history. Decline likely credentials.
  if (/(?:api[\s_-]?key|token|secret|password)\s*[:=]\s*\S{12,}/i.test(prompt) ||
      /[A-Za-z0-9+\/]{160,}={0,2}/.test(prompt)) {
    throw Error('Role prompt may include an access credential. Remove secrets before opening a browser draft URL.')
  }
  const url = 'https://chatgpt.com/?q=' + encodeURIComponent(prompt).replace(/'/g, '%27')
  if (url.length > MAX_LINK_LENGTH)
    throw Error('ChatGPT role prompt is too long for a browser draft link. Use manual copy/paste.')
  return url
}

/** Only open workers after their role scopes are human-approved. */
export function draftLinksForJob(job: ChatHarnessJob, batch: DraftBatch): DraftLink[] {
  if (batch !== 'coordinator' && batch !== 'workers' && batch !== 'all')
    throw Error('Unsupported ChatGPT draft batch')
  if (batch !== 'coordinator' && !job.approvedPlan)
    throw Error('Approve the coordinator plan before opening worker tabs')
  const selected = job.workers.filter(w =>
    batch === 'all' || (batch === 'coordinator' ? w.role === 'orchestrator' : w.role === 'worker'))
  if (selected.length > 21) throw Error('Exceeded the maximum 20 worker tabs plus coordinator')
  return selected.map(w => ({
    roleId: w.id,
    url: w.chatUrl ? safeChatUrl(w.chatUrl) : chatGptDraftUrl(buildChatRolePrompt(job, w.id)),
  }))
}

/**
 * Static PowerShell script with strongly validated HTTPS URLs. Role prompts
 * are URI-encoded, never interpolated as commands. The script is sent over
 * stdin, not via an untrusted command line or GitHub terminal.run.
 */
export function buildChatGptPowerShellScript(links: readonly DraftLink[]): string {
  if (links.length < 1 || links.length > 21) throw Error('Expected 1–21 ChatGPT tabs')
  const quotes = links.map(({url}) => {
    const draft = /^https:\/\/chatgpt\.com\/\?q=[A-Za-z0-9_.!~*%()\-]+$/.test(url)
    const existing = /^https:\/\/chatgpt\.com\/(?:c\/[A-Za-z0-9_-]{8,120}|g\/[A-Za-z0-9_-]{4,120}\/c\/[A-Za-z0-9_-]{8,120})$/.test(url)
    if ((!draft && !existing) || url.length > MAX_LINK_LENGTH)
      throw Error('Invalid or unsafe ChatGPT launch URL')
    return "'" + url + "'"
  })
  return "$ErrorActionPreference='Stop'; $urls=@(" + quotes.join(',') +
    "); $opened=0; foreach ($url in $urls) { Start-Process -FilePath $url -ErrorAction Stop; $opened++; Start-Sleep -Milliseconds 400 }; Write-Output ('opened:' + $opened)"
}

export async function openChatGptDraftsInPowerShell(
  links: readonly DraftLink[],
): Promise<{ opened: number; roles: string[]; submitted: false }> {
  if (process.platform !== 'win32')
    throw Error('PowerShell ChatGPT launcher is supported only on Windows')
  if (!links.length) return {opened: 0, roles: [], submitted: false}
  const script = buildChatGptPowerShellScript(links)
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn('powershell.exe',
      ['-NoLogo','-NoProfile','-NonInteractive','-Command','-'],
      {windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']})
    let stdout = ''
    let stderrBytes = 0
    const timer = setTimeout(() => {
      child.kill()
      reject(Error('PowerShell tab launcher timed out'))
    }, 90000)
    child.stdout.on('data', chunk => {
      stdout += String(chunk)
      if (stdout.length > 2048) child.kill()
    })
    // stderr may reveal private URLs; never forward its text to the renderer.
    child.stderr.on('data', chunk => {
      stderrBytes += Buffer.byteLength(chunk)
      if (stderrBytes > 2048) child.kill()
    })
    child.once('error', () => {
      clearTimeout(timer)
      reject(Error('Cannot start Windows PowerShell'))
    })
    child.once('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout)
      else reject(Error('PowerShell could not open all requested ChatGPT tabs'))
    })
    // PowerShell can exit before consuming stdin (e.g. policy denial or
    // startup failure). Without an error listener, EPIPE crashes Electron
    // instead of rejecting this user-initiated tab-opening request.
    child.stdin.once('error', () => {
      clearTimeout(timer)
      child.kill()
      reject(Error('PowerShell could not receive the tab launcher script'))
    })
    child.stdin.end(script + '\n')
  })
  const match = /^opened:(\d+)$/m.exec(output)
  const opened = match ? Number(match[1]) : 0
  if (opened !== links.length) throw Error('Could not verify all browser tab opening requests')
  return {opened, roles:links.map(link=>link.roleId), submitted:false}
}
