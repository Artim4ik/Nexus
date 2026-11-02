import { describe, expect, it } from 'vitest'
import { buildRelayRequest, type WorkspaceAction } from '../electron/chatgpt-free/relay-client'
import {
  createHarnessJob, safeChatUrl, validateHarnessPlan, validateWorkerReport,
} from '../electron/chatgpt-free/protocol'
import { validRobloxClientId } from '../electron/roblox/oauth'

const id = 'nexus-12345678'
const read: WorkspaceAction = {
  type: 'workspace.read', root: 'project', path: 'scenes/duck.py', purpose: 'Inspect authorized file',
}

// Each row represents a distinct OS-path or protocol boundary. These invoke
// production validators, not snapshots, fake transport successes, or fixtures
// counted more than once. Real remote/Windows E2E remains a separate gate.
const rejectedPaths = [
  ['', 'empty path'],
  ['.', 'current directory as path'],
  ['..', 'parent directory'],
  ['./file', 'explicit current directory'],
  ['../file', 'parent traversal prefix'],
  ['scenes/../secrets', 'mid-path traversal'],
  ['scenes/./duck.py', 'mid-path dot'],
  ['scenes//duck.py', 'empty path segment'],
  ['/etc/passwd', 'POSIX absolute path'],
  ['\\server\\share', 'Windows UNC root'],
  ['C:\\Windows\\System32', 'absolute Windows drive'],
  ['C:Windows', 'drive-relative path'],
  ['.git/config', 'Git metadata'],
  ['SCENES/.GIT/config', 'case-insensitive Git metadata'],
  ['.ssh/id_rsa', 'SSH secret directory'],
  ['.aws/credentials', 'AWS secret directory'],
  ['appdata/local/secret', 'Windows app data'],
  ['windows/system.ini', 'system Windows directory'],
  ['node_modules/package/file', 'dependency tree'],
  ['terminal-queue/results/id', 'relay control directory'],
  ['scenes/NUL', 'Windows null device'],
  ['scenes/NUL.txt', 'Windows null device with extension'],
  ['scenes/CON', 'Windows console device'],
  ['scenes/PRN', 'Windows printer device'],
  ['scenes/AUX', 'Windows auxiliary device'],
  ['scenes/COM1.txt', 'Windows serial device with extension'],
  ['scenes/LPT9', 'Windows printer port alias'],
  ['scenes/with:stream', 'Windows alternate data stream'],
  ['scenes/bad?.py', 'Windows wildcard question mark'],
  ['scenes/bad*.py', 'Windows wildcard asterisk'],
  ['scenes/bad|pipe', 'Windows pipe syntax'],
  ['scenes/bad<angle', 'Windows angle bracket'],
  ['scenes/bad"quote', 'Windows quote'],
  ['scenes/trailing.', 'Windows dropped trailing dot'],
  ['scenes/trailing ', 'Windows dropped trailing space'],
  ['scenes/new\nline', 'Windows newline control'],
  ['scenes/' + '\u0000' + 'nul', 'Windows null byte'],
  ['scenes/' + 'a'.repeat(360), 'overlength path'],
] as const

const rejectedRoots = ['C:/', 'C:/Windows', '/', '\\\\server', 'registry', 'system', '.ssh',
  'AppData', 'home', 'project/../../Windows'] as const
const rejectedOperations = ['terminal.run', 'terminal.exec', 'powershell', 'shell', 'workspace.delete',
  'workspace.chmod', 'system.reboot'] as const
const rejectedIds = ['', 'short', 'nexus/id', 'nexus..id', '../nexus-12345', 'nexus id',
  'nexus-12345678?', 'x'.repeat(81)] as const

describe('Windows GitHub Relay safety boundaries — real production serialization', () => {
  it.each(rejectedPaths)('rejects %s (%s)', (path) => {
    expect(() => buildRelayRequest({ ...read, path }, id)).toThrow('Invalid scoped Relay action')
  })
  it.each(rejectedRoots)('rejects non-authorized root %s', (root) => {
    expect(() => buildRelayRequest({ ...read, root }, id)).toThrow()
  })
  it.each(rejectedOperations)('rejects non-workspace action %s', (type) => {
    expect(() => buildRelayRequest({ ...read, type: type as WorkspaceAction['type'] }, id)).toThrow()
  })
  it.each(rejectedIds)('rejects forged or malformed request id %s', (requestId) => {
    expect(() => buildRelayRequest(read, requestId)).toThrow()
  })
  it.each(['', '  ', '\n\t', 'x'.repeat(241)])('rejects absent or unsafe approval purpose', (purpose) => {
    expect(() => buildRelayRequest({ ...read, purpose }, id)).toThrow()
  })
  it('preserves Unicode project filenames under an approved root without rewriting them', () => {
    const path = 'Моделі/качка.blend'
    const request = buildRelayRequest({ ...read, root: 'project', path }, id)
    expect(request.path).toBe(path)
    expect(request.id).toBe(id)
  })
  it.each([
    ['project', 'src/duck.py'], ['desktop', 'Game Projects/Launch a Duck!'],
    ['documents', 'NEXUS-Tasks/job-12345'], ['downloads', 'models/duck.blend'],
    ['pictures', 'screenshots/001.png'], ['videos', 'captures/gameplay.mp4'],
  ])('accepts explicitly scoped %s / %s file', (root, path) => {
    const request = buildRelayRequest({ ...read, root, path }, id)
    expect(request).toEqual({ version: 1, id, type: 'workspace.read', root, path, purpose: read.purpose })
  })
})

const job = createHarnessJob(
  'job-12345678', 'Verify NEXUS evidence', 'Review actual changes',
  'C:/Project', 'C:/Project/NEXUS-Tasks/job-12345678', 2,
)
const makePlan = () => ({
  version: 1, job_id: job.id,
  assignments: ['worker-01', 'worker-02'].map(worker_id => ({
    worker_id, title: 'Bounded scoped task', instructions: 'Implement assigned area only',
    acceptance: ['Test observed outputs'],
  })),
})
const invalidPlans: Array<[string, (p: ReturnType<typeof makePlan>) => void]> = [
  ['wrong schema version', p => { p.version = 2 }],
  ['different job id', p => { p.job_id = 'job-another1' }],
  ['no assignments', p => { p.assignments = [] }],
  ['missing a worker', p => { p.assignments.pop() }],
  ['extra assignment', p => { p.assignments.push({ ...p.assignments[0]! }) }],
  ['duplicate worker identity', p => { p.assignments[1]!.worker_id = 'worker-01' }],
  ['unknown worker', p => { p.assignments[1]!.worker_id = 'worker-99' }],
  ['empty task title', p => { p.assignments[0]!.title = '' }],
  ['whitespace task title', p => { p.assignments[0]!.title = '    ' }],
  ['overlong task title', p => { p.assignments[0]!.title = 'a'.repeat(161) }],
  ['empty worker instructions', p => { p.assignments[0]!.instructions = '' }],
  ['whitespace instructions', p => { p.assignments[0]!.instructions = '\n' }],
  ['overlong worker instructions', p => { p.assignments[0]!.instructions = 'x'.repeat(3501) }],
  ['empty acceptance checks', p => { p.assignments[0]!.acceptance = [] }],
  ['whitespace acceptance', p => { p.assignments[0]!.acceptance = ['   '] }],
  ['too many acceptance checks', p => { p.assignments[0]!.acceptance = Array(13).fill('Check') }],
  ['overlong acceptance item', p => { p.assignments[0]!.acceptance = ['x'.repeat(251)] }],
]
const baseReport = () => ({
  version: 1, job_id: job.id, worker_id: 'worker-01', status: 'completed',
  summary: 'Implementation verified by human reviewer',
  evidence: ['GitHub pull request with completed checks'],
  commit_sha: 'a'.repeat(40), pr_url: 'https://github.com/Artim4ik/Nexus/pull/50',
  test_result: 'Tests passed with recorded logs',
})
const invalidReports: Array<[string, (r: ReturnType<typeof baseReport>) => void]> = [
  ['wrong schema version', r => { r.version = 2 }],
  ['wrong job attribution', r => { r.job_id = 'job-somebody' }],
  ['wrong worker attribution', r => { r.worker_id = 'worker-02' }],
  ['invalid result status', r => { r.status = 'unreviewed' }],
  ['empty summary', r => { r.summary = '' }],
  ['short summary', r => { r.summary = 'no' }],
  ['whitespace-only summary', r => { r.summary = '     ' }],
  ['oversize summary', r => { r.summary = 'x'.repeat(2001) }],
  ['missing evidence', r => { (r as unknown as { evidence: unknown }).evidence = null }],
  ['too much evidence', r => { r.evidence = Array(21).fill('link') }],
  ['empty evidence item', r => { r.evidence = [''] }],
  ['whitespace-only evidence item', r => { r.evidence = ['   '] }],
  ['oversize evidence item', r => { r.evidence = ['x'.repeat(301)] }],
  ['short commit SHA', r => { r.commit_sha = 'abc' }],
  ['upper-case commit SHA', r => { r.commit_sha = 'A'.repeat(40) }],
  ['external PR domain', r => { r.pr_url = 'https://example.org/Artim4ik/Nexus/pull/1' }],
  ['different PR owner', r => { r.pr_url = 'https://github.com/other/Nexus/pull/1' }],
  ['PR URL query token', r => { r.pr_url = 'https://github.com/Artim4ik/Nexus/pull/50?token=secret' }],
  ['oversize test result', r => { r.test_result = 'x'.repeat(301) }],
]

const badChatUrls = [
  'http://chatgpt.com/c/12345678', 'https://chatgpt.com.evil.org/c/12345678',
  'https://evil.org/c/12345678', 'https://user:pass@chatgpt.com/c/12345678',
  'https://chatgpt.com:8443/c/12345678', 'https://chatgpt.com/c/12345678?token=secret',
  'https://chatgpt.com/c/12345678#secret', 'https://chatgpt.com/api/auth/session',
  'https://chatgpt.com/', 'javascript:alert(1)',
  'https://chatgpt.com/c/short', 'https://chatgpt.com/g/123/c/short',
  'https://chatgpt.com/c/12345678/other', 'https://chatgpt.com\\@evil.org/c/12345678',
  'ftp://chatgpt.com/c/12345678', 'https://chatgpt.com/c/12345678;session=123',
] as const

describe('ChatGPT Free human-attached coordinator trust boundaries', () => {
  it.each(invalidPlans)('rejects unapproved coordinator plan: %s', (_name, corrupt) => {
    const p = makePlan()
    corrupt(p)
    expect(() => validateHarnessPlan(p, job)).toThrow()
  })
  it.each(invalidReports)('rejects misattributed worker report: %s', (_name, corrupt) => {
    const r = baseReport()
    corrupt(r)
    expect(() => validateWorkerReport(r, job, 'worker-01')).toThrow()
  })
  it.each(badChatUrls)('rejects fake conversation identity %s', value => {
    expect(() => safeChatUrl(value)).toThrow()
  })
  it('normalizes a verified ChatGPT conversation trailing slash without changing identity', () => {
    expect(safeChatUrl('https://chatgpt.com/c/12345678/')).toBe('https://chatgpt.com/c/12345678')
  })
})

const badClientIds = ['', '1', '123456789', 'x'.repeat(40), '1'.repeat(41), ' 1234567890',
  '1234567890 ', '+1234567890', '123456789-', 'https://roblox.com', '１２３４５６７８９０',
  '1.234567890', '123456789a'] as const
describe('Roblox OAuth app ID parsing (not a live authenticated login)', () => {
  it.each(badClientIds)('rejects non-app Roblox Client ID %s', value => {
    expect(validRobloxClientId(value)).toBe(false)
  })
  it.each(['1'.repeat(10), '9'.repeat(40), '1426425950119854746'])(
    'accepts a numeric app-shaped ID %s without claiming it is registered',
    value => { expect(validRobloxClientId(value)).toBe(true) },
  )
})
