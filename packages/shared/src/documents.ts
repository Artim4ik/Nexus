/**
 * Second Brain documents and kanban model.
 * Rich-text bodies live in Yjs documents (Tiptap); this is the metadata +
 * linking layer that ties knowledge entries to code, events and tasks.
 */
import { z } from 'zod'

export const DocKind = z.enum(['document', 'kanban', 'folder'])
export type DocKind = z.infer<typeof DocKind>

export const DocMeta = z.object({
  id: z.string(),
  workspaceProjectId: z.string().optional(),
  parentId: z.string().nullable().default(null),
  kind: DocKind,
  title: z.string(),
  updatedAt: z.string(),
  createdAt: z.string(),
})
export type DocMeta = z.infer<typeof DocMeta>

export const LinkTarget = z.object({
  kind: z.enum([
    'file',
    'roblox_script',
    'analytics_event',
    'investigation',
    'git_commit',
    'agent_task',
    'ui_project',
    'document',
  ]),
  /** e.g. file path, Studio instance path, event name, commit sha */
  ref: z.string(),
  label: z.string().optional(),
})
export type LinkTarget = z.infer<typeof LinkTarget>

export const KanbanColumn = z.object({
  id: z.string(),
  title: z.string(),
  cardIds: z.array(z.string()).default([]),
})
export type KanbanColumn = z.infer<typeof KanbanColumn>

export const KanbanCard = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string().default(''),
  assignee: z.string().optional(),
  links: z.array(LinkTarget).default([]),
})
export type KanbanCard = z.infer<typeof KanbanCard>

export const KanbanBoard = z.object({
  columns: z.array(KanbanColumn),
  cards: z.array(KanbanCard),
})
export type KanbanBoard = z.infer<typeof KanbanBoard>

/** Extract [[wikilinks]] from a markdown/plain body. */
export function extractWikilinks(body: string): string[] {
  const out: string[] = []
  const re = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body)) !== null) out.push(m[1]!.trim())
  return out
}

/** Build a backlink index: target title → source doc ids. */
export function buildBacklinks(
  docs: Array<{ id: string; title: string; body: string }>,
): Map<string, string[]> {
  const byTitle = new Map(docs.map((d) => [d.title.toLowerCase(), d.id]))
  const back = new Map<string, string[]>()
  for (const d of docs) {
    for (const link of extractWikilinks(d.body)) {
      const target = byTitle.get(link.toLowerCase())
      if (!target || target === d.id) continue
      const arr = back.get(target) ?? []
      arr.push(d.id)
      back.set(target, arr)
    }
  }
  return back
}
