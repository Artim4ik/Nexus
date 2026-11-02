/** ChatGPT Free + GitHub Relay coordination contract.
 * ChatGPT consumer chats are HUMAN-activated; they are never CLI subprocesses.
 * Worker reports are untrusted until a human verifies their linked evidence.
 */
export type WorkerState = 'unlinked' | 'linked' | 'reported' | 'blocked' | 'verified'
export type HarnessState = 'waiting_for_chats' | 'waiting_for_workers' | 'review_workers' | 'ready_for_final_review' | 'complete'
export interface ChatWorker {
  id: string
  role: 'orchestrator' | 'worker'
  state: WorkerState
  chatUrl?: string
  report?: WorkerReport
}
export interface WorkerReport {
  version: 1
  job_id: string
  worker_id: string
  status: 'completed' | 'blocked'
  summary: string
  evidence: string[]
  commit_sha?: string
  pr_url?: string
  test_result?: string
}
export interface ChatHarnessJob {
  id: string
  title: string
  goal: string
  projectRoot: string
  workspacePath: string
  createdAt: string
  updatedAt: string
  status: HarnessState
  workers: ChatWorker[]
  finalAccepted: boolean
}

export const RELAY_REPO = 'Artim4ik/blender-chat-bridge'
export const RELAY_BRANCH = 'chat-terminal-queue'
export const ID_RE = /^[a-zA-Z0-9_-]{8,80}$/
export function safeJobId(id: string): boolean { return ID_RE.test(id) }
export function safeChatUrl(value: string): string {
  const u = new URL(value.trim())
  if (u.protocol !== 'https:' || u.hostname !== 'chatgpt.com' || u.username || u.password || u.port || u.search || u.hash ||
      !/^\/(?:c\/[a-zA-Z0-9_-]{8,120}|g\/[a-zA-Z0-9_-]{4,120}\/c\/[a-zA-Z0-9_-]{8,120})\/?$/.test(u.pathname)) {
    throw new Error('Use a real ChatGPT conversation URL (https://chatgpt.com/c/...) without query strings')
  }
  // A trailing slash does not create a distinct consumer conversation identity.
  return u.origin + u.pathname.replace(/\\/$/, '')
}
export function validateWorkerReport(input: unknown, job: ChatHarnessJob, roleId: string): WorkerReport {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid worker report')
  const r = input as Record<string, unknown>
  if (r.version !== 1 || r.job_id !== job.id || r.worker_id !== roleId ||
      (r.status !== 'completed' && r.status !== 'blocked') ||
      typeof r.summary !== 'string' || r.summary.length < 3 || r.summary.length > 2000 ||
      !Array.isArray(r.evidence) || r.evidence.length > 20 ||
      !r.evidence.every((e: unknown) => typeof e === 'string' && e.length > 0 && e.length <= 300) ||
      (r.commit_sha !== undefined && (typeof r.commit_sha !== 'string' || !/^[a-f0-9]{40}$/.test(r.commit_sha))) ||
      (r.pr_url !== undefined && (typeof r.pr_url !== 'string' || !/^https:\/\/github\.com\/Artim4ik\/[a-zA-Z0-9_.-]+\/pull\/[0-9]+$/.test(r.pr_url))) ||
      (r.test_result !== undefined && (typeof r.test_result !== 'string' || r.test_result.length > 300))) {
    throw Error('Invalid or misattributed worker report')
  }
  return {version:1,job_id:job.id,worker_id:roleId,status:r.status as WorkerReport['status'],
    summary:r.summary,evidence:r.evidence as string[],
    ...(r.commit_sha ? {commit_sha:r.commit_sha as string}:{}),
    ...(r.pr_url ? {pr_url:r.pr_url as string}:{}),
    ...(r.test_result ? {test_result:r.test_result as string}:{})}
}
export function deriveHarnessState(job: ChatHarnessJob): HarnessState {
  if (job.finalAccepted && job.workers.every(w => w.state === 'verified')) return 'complete'
  const others = job.workers.filter(w => w.role === 'worker')
  if (job.workers.some(w => !w.chatUrl)) return 'waiting_for_chats'
  if (others.some(w => w.state === 'blocked' || w.state === 'reported')) return 'review_workers'
  if (others.some(w => w.state !== 'verified')) return 'waiting_for_workers'
  return 'ready_for_final_review'
}
export function createHarnessJob(id: string, title: string, goal: string, projectRoot: string,
  workspacePath: string, workerCount: number, now = new Date().toISOString()): ChatHarnessJob {
  if (!safeJobId(id) || !title.trim() || title.length > 160 || !goal.trim() || goal.length > 6000 ||
      !Number.isInteger(workerCount) || workerCount < 1 || workerCount > 20) throw Error('Invalid ChatGPT harness job')
  const workers: ChatWorker[] = [{id:'orchestrator',role:'orchestrator',state:'unlinked'},
    ...Array.from({length:workerCount},(_,i) => ({
      id:'worker-'+String(i+1).padStart(2,'0'),role:'worker' as const,state:'unlinked' as const
    }))]
  return {id,title,goal,projectRoot,workspacePath,createdAt:now,updatedAt:now,
    workers,status:'waiting_for_chats',finalAccepted:false}
}
export function withRoleChat(job: ChatHarnessJob, roleId: string, url: string): ChatHarnessJob {
  const chatUrl = safeChatUrl(url)
  const target = job.workers.find(w => w.id === roleId)
  if (!target) throw Error('Unknown worker')
  // A report is bound to a specific conversation identity. Never transfer its
  // reviewed/verified evidence to a different ChatGPT chat by changing the URL.
  if (target.report && target.chatUrl !== chatUrl) {
    throw Error('Cannot rebind a reported worker to a different chat; create a new job')
  }
  const next = {...job,finalAccepted:target.chatUrl === chatUrl ? job.finalAccepted : false,workers:job.workers.map(w =>
    w.id === roleId ? {...w,chatUrl,state:w.state === 'unlinked' ? 'linked' as const : w.state} : w)}
  next.status = deriveHarnessState(next)
  return next
}
export function withWorkerReport(job: ChatHarnessJob, roleId: string, report: WorkerReport): ChatHarnessJob {
  if (!job.workers.some(w => w.id === roleId)) throw Error('Unknown worker')
  const next = {...job,finalAccepted:false,workers:job.workers.map(w => w.id === roleId
    ? {...w,report,state:report.status === 'blocked' ? 'blocked' as const : 'reported' as const} : w)}
  next.status = deriveHarnessState(next)
  return next
}
export function verifyWorker(job: ChatHarnessJob, roleId: string): ChatHarnessJob {
  const target = job.workers.find(w => w.id === roleId)
  if (!target || target.role !== 'worker' || target.state !== 'reported' || target.report?.status !== 'completed' ||
      !target.report.evidence.length) throw Error('Worker requires a completed report with evidence before verification')
  const next = {...job,workers:job.workers.map(w =>
    w.id === roleId ? {...w,state:'verified' as const} : w)}
  next.status = deriveHarnessState(next)
  return next
}
export function acceptFinal(job: ChatHarnessJob): ChatHarnessJob {
  const others = job.workers.filter(w => w.role === 'worker')
  if (!others.every(w => w.state === 'verified') ||
      job.workers[0]?.state !== 'reported' || job.workers[0].report?.status !== 'completed' ||
      !job.workers[0].report.evidence.length) {
    throw Error('Cannot complete: all worker evidence and final orchestrator report must be reviewed')
  }
  const next = {...job,finalAccepted:true,workers:job.workers.map(w=>w.role === 'orchestrator'
    ? {...w,state:'verified' as const}:w)}
  next.status = deriveHarnessState(next)
  return next
}
export function buildChatRolePrompt(job: ChatHarnessJob, roleId: string): string {
  const worker = job.workers.find(w => w.id === roleId)
  if (!worker) throw Error('Unknown worker')
  const others = job.workers.filter(w => w.role === 'worker').map(w => w.id).join(', ')
  const reportPath = `nexus-harness/reports/${job.id}/${roleId}.json`
  return [
    worker.role === 'orchestrator' ? 'You are the NEXUS ChatGPT FREE human-attached coordinator.' :
      `You are NEXUS ChatGPT FREE worker ${roleId} of ${others}.`,
    'ChatGPT Free is NOT a background daemon. You only work when a user turn and the required connected tools are available.',
    `Project: ${job.title}`, `Goal: ${job.goal}`, `Workspace: ${job.workspacePath}`,
    `Job ID: ${job.id}; role: ${roleId}`,
    'Use the connected GitHub app with access to private Artim4ik/Nexus and Artim4ik/blender-chat-bridge.',
    'Windows protocol: write version=1 structured workspace.* requests to terminal-queue/requests/ID.json on branch chat-terminal-queue of Artim4ik/blender-chat-bridge.',
    'Allowed: workspace.read/list/mkdir/write/patch/test in fixed roots (project/desktop/documents/downloads/pictures/videos).',
    'Do not issue arbitrary terminal.run without a separate Windows RUN ONCE approval; no permissions bypass.',
    'Only claim local execution when the matching terminal-queue/results/ID.json confirms it; a queued request is not a result.',
    `When verified evidence exists, create one JSON worker report at ${reportPath} on chat-terminal-queue branch:`,
    JSON.stringify({version:1,job_id:job.id,worker_id:roleId,status:'completed',
      summary:'Actual work performed',evidence:['GitHub commit/PR URL or real test/result ID'],test_result:'Observed test status'},null,2),
    'Never claim a chat was spawned, a message auto-sent, tests passed, or a background agent worked without evidence.',
    worker.role === 'orchestrator'
      ? `Workers: ${others}. Check their report files, real GitHub PRs and CI. Do not declare the project finished until all have verifiable completed reports and independent QA is accepted. If anything is pending, report WAITING and the blocker; respond to subsequent user turns.`
      : 'Use your assigned scope; report BLOCKED with a concrete blocker when tools or permissions are missing. Do not fabricate completion.',
    'Do not send private credentials, session cookies, arbitrary shell code or unrelated files to GitHub reports.'
  ].join('\n\n')
}
