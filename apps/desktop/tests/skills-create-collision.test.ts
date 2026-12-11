import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSkill } from '../electron/main/skills-manager'

const originalCwd = process.cwd()
const roots: string[] = []
afterEach(() => {
  process.chdir(originalCwd)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'nexus-create-skill-'))
  roots.push(root)
  process.chdir(root)
  mkdirSync(join(root, 'skills'))
  return root
}

describe('createSkill does not overwrite disabled or existing skills', () => {
  it('rejects a disabled skill with the same logical name without modifying its content', () => {
    const root = workspace()
    const disabled = join(root, 'skills', 'demo.disabled')
    mkdirSync(disabled)
    writeFileSync(join(disabled, 'SKILL.md'), 'user content')
    expect(() => createSkill('nexus-skills', 'demo', 'replacement')).toThrow(/already exists/)
    expect(readFileSync(join(disabled, 'SKILL.md'), 'utf8')).toBe('user content')
    expect(existsSync(join(root, 'skills', 'demo'))).toBe(false)
  })

  it('rejects unsupported read-only hooks source without creating a skill', () => {
    const root = workspace()
    expect(() => createSkill('claude-hooks', 'hook', 'should not be created')).toThrow(/unsupported/)
    expect(existsSync(join(root, 'skills', 'hook'))).toBe(false)
  })

  it('creates a new project skill once, preserving it on duplicate attempts', () => {
    const root = workspace()
    const item = createSkill('nexus-skills', 'Demo', 'original description')
    expect(item.enabled).toBe(true)
    expect(readFileSync(join(item.path, 'SKILL.md'), 'utf8')).toContain('original description')
    expect(() => createSkill('nexus-skills', 'Demo', 'replacement')).toThrow(/already exists/)
    expect(readFileSync(join(root, 'skills', 'demo', 'SKILL.md'), 'utf8')).toContain('original description')
  })
})
