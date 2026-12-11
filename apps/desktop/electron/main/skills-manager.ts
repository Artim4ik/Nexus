/**
 * Skills / prompts / hooks manager for locally installed AI agents.
 *
 * Reads the REAL agent configuration on this machine and lets the user
 * enable/disable items without leaving NEXUS:
 *   - Claude Code skills:  ~/.claude/skills/<name>/SKILL.md
 *   - Claude Code hooks:   ~/.claude/settings.json → hooks (read-only summary)
 *   - Codex prompts:       ~/.codex/prompts/<name>.md
 *   - NEXUS project skills: <repo>/skills/<name>/SKILL.md
 * Toggling renames the folder/file with a `.disabled` suffix — a fully
 * reversible, agent-native mechanism (no invented plugin APIs).
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'

export type SkillSource = 'claude-skills' | 'codex-prompts' | 'nexus-skills' | 'claude-hooks'

export interface SkillItem {
  id: string
  source: SkillSource
  name: string
  path: string
  enabled: boolean
  /** first non-heading line of SKILL.md / prompt body (preview) */
  description: string
}

const DISABLED_SUFFIX = '.disabled'

function firstMeaningfulLine(text: string): string {
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (t.length > 0 && !t.startsWith('#') && !t.startsWith('---')) return t.slice(0, 140)
  }
  return ''
}

function scanSkillDirs(root: string, source: SkillSource, out: SkillItem[]): void {
  if (!existsSync(root)) return
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const enabled = !entry.name.endsWith(DISABLED_SUFFIX)
    const name = enabled ? entry.name : entry.name.slice(0, -DISABLED_SUFFIX.length)
    const dir = join(root, entry.name)
    const skillFile = join(dir, 'SKILL.md')
    if (!existsSync(skillFile)) continue
    out.push({
      id: `${source}:${name}`,
      source,
      name,
      path: dir,
      enabled,
      description: firstMeaningfulLine(readFileSync(skillFile, 'utf8')),
    })
  }
}

function scanPromptFiles(root: string, out: SkillItem[]): void {
  if (!existsSync(root)) return
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const enabled = !entry.name.endsWith(`${DISABLED_SUFFIX}.md`)
    const name = enabled ? entry.name.replace(/\.md$/, '') : entry.name.replace(`${DISABLED_SUFFIX}.md`, '')
    out.push({
      id: `codex-prompts:${name}`,
      source: 'codex-prompts',
      name,
      path: join(root, entry.name),
      enabled,
      description: firstMeaningfulLine(readFileSync(join(root, entry.name), 'utf8')),
    })
  }
}

export interface SkillsSnapshot {
  items: SkillItem[]
  hooks: Array<{ event: string; summary: string }>
  roots: Record<SkillSource, string>
}

export function scanSkills(nexusRepoRoot?: string): SkillsSnapshot {
  const home = homedir()
  const claudeRoot = join(home, '.claude', 'skills')
  const codexRoot = join(home, '.codex', 'prompts')
  const nexusRoot = nexusRepoRoot ? join(nexusRepoRoot, 'skills') : ''

  const items: SkillItem[] = []
  scanSkillDirs(claudeRoot, 'claude-skills', items)
  scanPromptFiles(codexRoot, items)
  if (nexusRoot) scanSkillDirs(nexusRoot, 'nexus-skills', items)

  // Claude hooks: read-only summary from settings.json
  const hooks: Array<{ event: string; summary: string }> = []
  const settingsPath = join(home, '.claude', 'settings.json')
  if (existsSync(settingsPath)) {
    try {
      const cfg = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
        hooks?: Record<string, Array<{ matcher?: string; hooks?: Array<{ type: string; command: string }> }>>
      }
      for (const [event, matchers] of Object.entries(cfg.hooks ?? {})) {
        for (const m of matchers) {
          const cmds = (m.hooks ?? []).map((h) => h.command).join(' | ').slice(0, 120)
          hooks.push({ event, summary: `${m.matcher ? `[${m.matcher}] ` : ''}${cmds}` })
        }
      }
    } catch {
      hooks.push({ event: 'settings.json', summary: '(unparsable)' })
    }
  }

  return {
    items,
    hooks,
    roots: {
      'claude-skills': claudeRoot,
      'codex-prompts': codexRoot,
      'nexus-skills': nexusRoot,
      'claude-hooks': settingsPath,
    },
  }
}

/** Enable/disable by renaming with a .disabled suffix (reversible). */
export function toggleSkill(item: SkillItem): SkillItem {
  const isFile = item.source === 'codex-prompts'
  const target = isFile
    ? item.enabled
      ? item.path.replace(/\.md$/, `${DISABLED_SUFFIX}.md`)
      : item.path.replace(new RegExp(`${DISABLED_SUFFIX}\\.md$`), '.md')
    : item.enabled
      ? item.path + DISABLED_SUFFIX
      : item.path.replace(new RegExp(`${DISABLED_SUFFIX}$`), '')
  // Never overwrite the other state (POSIX rename replaces existing files).
  // A stale renderer snapshot must not destroy a separately edited skill/prompt.
  if (!existsSync(item.path)) throw new Error('skill no longer exists; refresh the list')
  if (existsSync(target)) throw new Error('skill toggle target already exists; resolve the duplicate first')
  renameSync(item.path, target)
  return { ...item, path: target, enabled: !item.enabled }
}

export function readSkillBody(item: SkillItem): string {
  if (item.source === 'codex-prompts') return readFileSync(item.path, 'utf8')
  return readFileSync(join(item.path, 'SKILL.md'), 'utf8')
}

export function writeSkillBody(item: SkillItem, body: string): void {
  if (item.source === 'codex-prompts') writeFileSync(item.path, body)
  else writeFileSync(join(item.path, 'SKILL.md'), body)
}

const SKILL_TEMPLATE = (name: string, description: string) => `---
name: ${name}
description: ${description}
---

# ${name}

## Purpose
${description}

## When to use
(describe trigger conditions)

## Steps
1. …

## Safety limits
- (what must never happen)

## Verification
- (how to check success)
`

/** Create a new skill/prompt in the chosen agent's folder. */
export function createSkill(source: SkillSource, name: string, description: string): SkillItem {
  if (source !== 'claude-skills' && source !== 'codex-prompts' && source !== 'nexus-skills') {
    throw new Error('unsupported skill creation source')
  }
  const home = homedir()
  const safe = name.trim().replace(/[^a-zA-Z0-9-_]/g, '-').toLowerCase()
  if (!safe) throw new Error('invalid name')
  if (source === 'codex-prompts') {
    const root = join(home, '.codex', 'prompts')
    mkdirSync(root, { recursive: true })
    const path = join(root, `${safe}.md`)
    if (existsSync(path) || existsSync(join(root, `${safe}.disabled.md`))) throw new Error('prompt already exists (enabled or disabled)')
    writeFileSync(path, `# ${name}\n\n${description}\n\n## Steps\n1. …\n`, { flag: 'wx' })
    return { id: `codex-prompts:${safe}`, source, name: safe, path, enabled: true, description }
  }
  const root = source === 'claude-skills' ? join(home, '.claude', 'skills') : join(process.cwd(), 'skills')
  const dir = join(root, safe)
  if (existsSync(dir) || existsSync(`${dir}.disabled`)) throw new Error('skill already exists (enabled or disabled)')
  mkdirSync(root, { recursive: true })
  mkdirSync(dir)
  writeFileSync(join(dir, 'SKILL.md'), SKILL_TEMPLATE(name, description || 'TODO: describe'))
  return { id: `${source}:${safe}`, source, name: safe, path: dir, enabled: true, description }
}
