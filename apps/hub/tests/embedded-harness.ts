/**
 * Self-contained hub test harness: boots a REAL embedded PostgreSQL, runs
 * migrations, starts the Fastify app AND the Hocuspocus collab server on
 * ephemeral ports. No Docker required. Used by the two-client E2E suites.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// embedded-postgres must be imported before the app modules set DATABASE_URL
import EmbeddedPostgres from 'embedded-postgres'

export interface HubHarness {
  restUrl: string
  collabUrl: string
  pgPort: number
  stop(): Promise<void>
}

let pgCounter = 50000 + Math.floor(Math.random() * 15000) // avoid cross-run collisions

export async function startHubHarness(): Promise<HubHarness> {
  // CI uses an actual PostgreSQL service. The bundled embedded binary links
  // against an old ICU library unavailable on current ubuntu-latest images.
  // Preserve the embedded path for developers who have a compatible runtime.
  const externalDatabaseUrl = process.env['HUB_TEST_DATABASE_URL']
  let stopDatabase: (() => Promise<void>) | undefined
  let pgPort: number
  if (externalDatabaseUrl) {
    const parsed = new URL(externalDatabaseUrl)
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
      throw new Error('HUB_TEST_DATABASE_URL must be a PostgreSQL URL')
    }
    pgPort = Number(parsed.port || '5432')
    process.env['DATABASE_URL'] = externalDatabaseUrl
  } else {
    const dataDir = mkdtempSync(join(tmpdir(), 'nexus-hub-e2e-'))
    pgPort = pgCounter++ // unique per concurrent embedded harness
    const pg = new (EmbeddedPostgres as unknown as new (opts: Record<string, unknown>) => {
      initialise(): Promise<void>
      start(): Promise<void>
      stop(): Promise<void>
      createDatabase(name: string): Promise<void>
    })({
      databaseDir: dataDir,
      user: 'nexus',
      password: 'nexus',
      port: pgPort,
      persistent: false,
      onError: (msg: string) => console.error('[embedded-pg]', msg),
    })
    await pg.initialise()
    await pg.start()
    await pg.createDatabase('nexus')
    stopDatabase = () => pg.stop()
    process.env['DATABASE_URL'] = `postgres://nexus:nexus@127.0.0.1:${pgPort}/nexus`
  }
  process.env['JWT_SECRET'] = 'e2e-harness-secret-e2e-harness-secret'

  // dynamic imports AFTER env is set (modules read env at import time)
  const { buildApp } = await import('../src/app.js')
  const { startCollab, getCollabPort } = await import('../src/collab/index.js')
  const { migrate } = await import('drizzle-orm/node-postgres/migrator')
  const { db, pool } = await import('../src/db/index.js')
  const { join: pjoin } = await import('node:path')
  const { dirname } = await import('node:path')
  const { fileURLToPath } = await import('node:url')

  await migrate(db, { migrationsFolder: pjoin(dirname(fileURLToPath(import.meta.url)), '..', 'drizzle') })
  const app = await buildApp()
  await app.listen({ port: 0, host: '127.0.0.1' })
  const address = app.server.address()
  const restPort = typeof address === 'object' && address ? address.port : 0
  const collab = await startCollab((text, values) => pool.query(text, values), 0)
  const collabPort = getCollabPort()

  return {
    restUrl: `http://127.0.0.1:${restPort}`,
    collabUrl: `ws://127.0.0.1:${collabPort}`,
    pgPort,
    async stop() {
      try {
        await collab.destroy()
        await app.close()
        await pool.end()
      } finally {
        await stopDatabase?.()
      }
    },
  }
}
