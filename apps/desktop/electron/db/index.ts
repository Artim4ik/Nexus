import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import * as schema from './schema.js'
import { MIGRATIONS } from './migrations.js'

export type Db = BetterSQLite3Database<typeof schema>
export interface DbBundle {
  db: Db
  raw: Database.Database
  close(): void
}

/**
 * Open (and migrate) the local NEXUS database.
 * @param path file path, or ':memory:' for tests
 */
export function openDatabase(path: string): DbBundle {
  const raw = new Database(path)
  raw.pragma('journal_mode = WAL')
  raw.pragma('foreign_keys = ON')

  const current = raw.pragma('user_version', { simple: true }) as number
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue
    const tx = raw.transaction(() => {
      raw.exec(migration.sql)
      raw.pragma(`user_version = ${migration.version}`)
    })
    tx()
  }

  const db = drizzle(raw, { schema })
  return {
    db,
    raw,
    close() {
      raw.close()
    },
  }
}

/** Default on-disk location is decided by the caller (app.getPath('userData')). */
export { schema }
