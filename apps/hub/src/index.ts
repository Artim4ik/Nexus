/**
 * Hub entry point: migrate → REST API (Fastify) + collab WebSocket
 * (Hocuspocus) with graceful shutdown.
 */
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app.js'
import { startCollab } from './collab/index.js'
import { db, pool } from './db/index.js'
import { env } from './env.js'

const here = dirname(fileURLToPath(import.meta.url))
// dist/index.js → ../drizzle ; src/index.ts → ../../drizzle (tsx dev)
const migrationsFolder = join(here, '..', 'drizzle')

async function waitForDatabase(retries = 10, delayMs = 2000): Promise<void> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await pool.query('SELECT 1')
      return
    } catch (err) {
      if (attempt === retries) throw err
      console.warn(`[hub] database not reachable (attempt ${attempt}/${retries}), retrying...`)
      await new Promise((r) => setTimeout(r, delayMs))
    }
  }
}

async function main(): Promise<void> {
  console.log(`[hub] NEXUS collaboration hub starting (api :${env.PORT}, collab :${env.COLLAB_PORT})`)
  await waitForDatabase()
  await mkdir(dirname(migrationsFolder), { recursive: true })
  await migrate(db, { migrationsFolder })
  console.log('[hub] database migrations applied')

  const app = await buildApp()
  await app.listen({ port: env.PORT, host: env.HOST })
  console.log(`[hub] REST API listening on http://${env.HOST}:${env.PORT}`)

  const collab = await startCollab((text, values) => pool.query(text, values))
  console.log(`[hub] collab WebSocket listening on ws://${env.HOST}:${env.COLLAB_PORT}`)

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[hub] ${signal} received, shutting down...`)
    try {
      await collab.destroy()
      await app.close()
      await pool.end()
    } finally {
      process.exit(0)
    }
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err) => {
  console.error('[hub] fatal startup error:', err)
  process.exit(1)
})
