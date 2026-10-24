/**
 * Skills / prompts / hooks manager for Claude Code, Codex and NEXUS.
 * Toggling renames with `.disabled` — native, reversible, agent-compatible.
 */
import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Input, Field, Select } from './ui'

type SkillItem = {
  id: string
  source: 'claude-skills' | 'codex-prompts' | 'nexus-skills' | 'claude-hooks'
  name: string
  path: string
  enabled: boolean
  description: string
}

const SOURCE_LABELS: Record<SkillItem['source'], string> = {
  'claude-skills': 'Claude Code · skills',
  'codex-prompts': 'Codex · prompts',
  'nexus-skills': 'NEXUS · project skills',
  'claude-hooks': 'Claude Code · hooks',
}

export function SkillsManager() {
  const [items, setItems] = useState<SkillItem[]>([])
  const [hooks, setHooks] = useState<Array<{ event: string; summary: string }>>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [body, setBody] = useState('')
  const [newSource, setNewSource] = useState<'claude-skills' | 'codex-prompts'>('claude-skills')
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')

  const reload = () =>
    void window.nexus.skills.list().then((snap) => {
      setItems(snap.items as SkillItem[])
      setHooks(snap.hooks)
    })
  useEffect(reload, [])

  const open = async (item: SkillItem) => {
    if (openId === item.id) {
      setOpenId(null)
      return
    }
    setBody(await window.nexus.skills.read(item))
    setOpenId(item.id)
  }

  const toggle = async (item: SkillItem) => {
    await window.nexus.skills.toggle(item)
    reload()
  }

  const save = async (item: SkillItem) => {
    await window.nexus.skills.write(item, body)
    reload()
  }

  const create = async () => {
    if (!newName.trim()) return
    try {
      await window.nexus.skills.create(newSource, newName.trim(), newDesc.trim())
      setNewName('')
      setNewDesc('')
      reload()
    } catch (e) {
      alert(String(e))
    }
  }

  return (
    <Panel
      title="Skills, prompts & hooks"
      actions={<Button variant="ghost" onClick={reload}>Refresh</Button>}
    >
      <div className="flex flex-col gap-3">
        {items.length === 0 && hooks.length === 0 ? (
          <Empty
            icon="⚙"
            title="No skills found"
            hint="Claude Code skills live in ~/.claude/skills, Codex prompts in ~/.codex/prompts. Create one below."
          />
        ) : (
          <ul className="flex flex-col gap-1.5">
            {items.map((item) => (
              <li key={item.id} className="bg-panel2 rounded-lg overflow-hidden">
                <div className="flex items-center gap-3 px-3 py-2">
                  <button className="flex-1 text-left min-w-0" onClick={() => void open(item)}>
                    <div className="text-[13px] truncate">
                      {item.name} <span className="text-dim text-[11px]">{SOURCE_LABELS[item.source]}</span>
                    </div>
                    {item.description && <div className="text-[11px] text-dim truncate">{item.description}</div>}
                  </button>
                  <Badge tone={item.enabled ? 'ok' : 'dim'}>{item.enabled ? 'enabled' : 'disabled'}</Badge>
                  <Button
                    variant={item.enabled ? 'danger' : 'ok'}
                    onClick={() => void toggle(item)}
                  >
                    {item.enabled ? 'Disable' : 'Enable'}
                  </Button>
                </div>
                {openId === item.id && (
                  <div className="border-t border-edge p-2 flex flex-col gap-2">
                    <textarea
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                      rows={14}
                      className="font-mono text-[11px]"
                    />
                    <div className="flex items-center gap-2">
                      <Button variant="primary" onClick={() => void save(item)}>Save</Button>
                      <span className="text-[10px] text-dim font-mono truncate">{item.path}</span>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {hooks.length > 0 && (
          <div>
            <div className="text-[11px] uppercase text-dim mb-1.5">Claude Code hooks (read-only, edit in ~/.claude/settings.json)</div>
            <ul className="flex flex-col gap-1">
              {hooks.map((h, i) => (
                <li key={i} className="text-[11px] bg-panel2 rounded px-3 py-1.5 font-mono text-dim">
                  <span className="text-accent">{h.event}</span> {h.summary}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex items-end gap-2 border-t border-edge pt-3">
          <Field label="Create">
            <Select value={newSource} onChange={(e) => setNewSource(e.target.value as 'claude-skills' | 'codex-prompts')}>
              <option value="claude-skills">Claude Code skill</option>
              <option value="codex-prompts">Codex prompt</option>
            </Select>
          </Field>
          <Field label="Name">
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="pool-retention-fix" />
          </Field>
          <Field label="Description">
            <Input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="What it does" />
          </Field>
          <Button variant="primary" onClick={() => void create()} disabled={!newName.trim()}>Create</Button>
        </div>
      </div>
    </Panel>
  )
}
