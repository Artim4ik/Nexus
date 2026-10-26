import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import * as schema from '../db/schema.js'
import type { FlokzyClient } from './client.js'

export interface SyncToSecondBrainOptions {
  projectId?: string
  limit?: number
}

export interface SyncToSecondBrainResult {
  imported: number
  updated: number
  pages: string[]
}

/**
 * Syncs knowledge pages from Flokzy into local Second Brain (`docs` table)
 * and the local knowledge store.
 */
export async function syncFlokzyToSecondBrain(
  client: FlokzyClient,
  db: Db,
  knowledge?: unknown,
  opts: SyncToSecondBrainOptions = {},
): Promise<SyncToSecondBrainResult> {
  if (!client.isConfigured()) {
    throw new Error('Flokzy API client is not configured with an API key.')
  }

  const limit = opts.limit ?? 150
  let hits = await client.searchKnowledge('', limit)

  if (opts.projectId) {
    hits = hits.filter((h) => h.projectId === opts.projectId)
  }

  let imported = 0
  let updated = 0
  const pages: string[] = []

  for (const hit of hits) {
    try {
      const detail = await client.getKnowledgePage(hit.id)
      const pageTitle = (detail.page?.title || hit.title || 'Untitled').trim()
      const docTitle = pageTitle.startsWith('[Flokzy]') ? pageTitle : `[Flokzy] ${pageTitle}`
      const nowIso = new Date().toISOString()
      const webUrl = client.getConfig().webUrl || 'https://flokzy.com'
      const flokzyPageUrl = `${webUrl}/app/knowledge?page=${hit.id}`
      const tagsList = detail.page?.tags ?? hit.tags ?? []
      const tagsStr = tagsList.join(', ')
      const authorStr = detail.page?.authorName ?? hit.author ?? 'Flokzy'
      const updatedStr = detail.page?.updatedAt ?? hit.updatedAt ?? nowIso

      const markdownBody = detail.body ?? ''

      // Check if document already exists by title in Second Brain docs
      const [existing] = db
        .select()
        .from(schema.docs)
        .where(eq(schema.docs.title, docTitle))
        .all()

      if (existing) {
        db.update(schema.docs)
          .set({
            body: markdownBody,
            updatedAt: nowIso,
          })
          .where(eq(schema.docs.id, existing.id))
          .run()
        updated++
      } else {
        db.insert(schema.docs)
          .values({
            id: randomUUID(),
            projectId: null,
            parentId: null,
            kind: 'document',
            title: docTitle,
            body: markdownBody,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run()
        imported++
      }

      pages.push(docTitle)

      // Also record into KnowledgeStore if available
      if (knowledge && typeof knowledge === 'object' && 'store' in knowledge) {
        const store = (knowledge as { store?: Record<string, unknown> }).store
        if (store) {
          if (typeof store['recordKnowledge'] === 'function') {
            ;(store['recordKnowledge'] as (...args: unknown[]) => unknown)({
              title: docTitle,
              body: markdownBody,
              tags: detail.page?.tags ?? [],
              source: 'flokzy',
            })
          } else if (typeof store['saveKnowledge'] === 'function') {
            const ws = typeof (knowledge as Record<string, unknown>)['workspaceId'] === 'function'
              ? ((knowledge as Record<string, unknown>)['workspaceId'] as () => string)()
              : 'local'
            ;(store['saveKnowledge'] as (...args: unknown[]) => unknown)(ws, {
              title: docTitle,
              body: markdownBody,
              sourceRefs: [],
              author: 'flokzy',
              verified: true,
              kind: 'source_fact',
            })
          }
        }
      }
    } catch (err) {
      console.warn(`[Flokzy Sync] Failed to sync page ${hit.id}:`, err)
    }
  }

  return { imported, updated, pages }
}
