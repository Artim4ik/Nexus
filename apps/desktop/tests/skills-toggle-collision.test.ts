import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toggleSkill, type SkillItem } from '../electron/main/skills-manager'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(source: 'claude-skills' | 'codex-prompts', enabled: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'nexus-skills-toggle-'))
  roots.push(root)
  const base = join(root, 'demo')
  const path = source === 'codex-prompts'
    ? `${base}${enabled ? '' : '.disabled'}.md`
    : `${base}${enabled ? '' : '.disabled'}`
  if (source === 'codex-prompts') writeFileSync(path, 'original')
  else { mkdirSync(path); writeFileSync(join(path, 'SKILL.md'), 'original') }
  const item: SkillItem = { id: `${source}:demo`, source, name: 'demo', path, enabled, description: '' }
  return { root, base, item }
}

describe('skill toggles preserve user content', () => {
  for (const source of ['claude-skills', 'codex-prompts'] as const) {
    for (const enabled of [true, false]) {
      it(`refuses a collision for ${source}, enabled=${enabled}`, () => {
        const { base, item } = fixture(source, enabled)
        const other = source === 'codex-prompts'
          ? `${base}${enabled ? '.disabled' : ''}.md`
          : `${base}${enabled ? '.disabled' : ''}`
        if (source === 'codex-prompts') writeFileSync(other, 'independent edits')
        else { mkdirSync(other); writeFileSync(join(other, 'SKILL.md'), 'independent edits') }
        expect(() => toggleSkill(item)).toThrow(/target already exists/)
        expect(readFileSync(source === 'codex-prompts' ? item.path : join(item.path, 'SKILL.md'), 'utf8')).toBe('original')
        expect(readFileSync(source === 'codex-prompts' ? other : join(other, 'SKILL.md'), 'utf8')).toBe('independent edits')
      })
      it(`toggles without collision for ${source}, enabled=${enabled}`, () => {
        const { item } = fixture(source, enabled)
        const updated = toggleSkill(item)
        expect(updated.enabled).toBe(!enabled)
        expect(readFileSync(source === 'codex-prompts' ? updated.path : join(updated.path, 'SKILL.md'), 'utf8')).toBe('original')
        expect(() => toggleSkill(item)).toThrow(/no longer exists/)
      })
    }
  }
})
