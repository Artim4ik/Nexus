/**
 * Hub runtime configuration, resolved once from process.env.
 *
 * Every value has a local-development default so `pnpm dev` works out of the
 * box; anything security-relevant (JWT_SECRET) warns loudly when defaulted.
 */

/** Typed view of the hub's environment. */
export interface HubEnv {
  /** PostgreSQL connection string. */
  DATABASE_URL: string
  /** JWT signing secret (REST + collab). */
  JWT_SECRET: string
  /** REST API (Fastify) port. */
  PORT: number
  /** Collaborative editing WebSocket (Hocuspocus) port. */
  COLLAB_PORT: number
  /** Bind address for both servers. */
  HOST: string
  /** Telemetry ingest rate limit, requests per minute per ingest key. */
  INGEST_RATE_LIMIT_MAX: number
}

const DEV_JWT_SECRET = 'dev-insecure-secret'

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback
}

if (!process.env.JWT_SECRET) {
  console.warn(
    '[hub] JWT_SECRET is not set — using an insecure development fallback. ' +
      'Set JWT_SECRET before hosting the hub for a team.',
  )
}

export const env: HubEnv = {
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://nexus:nexus@localhost:5432/nexus',
  JWT_SECRET: process.env.JWT_SECRET ?? DEV_JWT_SECRET,
  PORT: intFromEnv('PORT', 8787),
  COLLAB_PORT: intFromEnv('COLLAB_PORT', 8788),
  HOST: process.env.HOST ?? '127.0.0.1',
  INGEST_RATE_LIMIT_MAX: intFromEnv('INGEST_RATE_LIMIT_MAX', 60),
}
