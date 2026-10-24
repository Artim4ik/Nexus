/**
 * Hocuspocus collaboration server (separate HTTP/WS listener on COLLAB_PORT).
 *
 * Clients connect with the same JWT used for the REST API and address
 * documents as `ws:{workspaceId}:{docId}`. Yjs state is persisted to the
 * `doc_states` table (debounced by Hocuspocus itself).
 */
import { Server, type Document } from '@hocuspocus/server'
import { createVerifier } from 'fast-jwt'
import * as Y from 'yjs'
import { env } from '../env.js'
import { type HubTokenPayload } from '../auth.js'

/** Context attached to every authenticated websocket connection. */
export interface CollabContext {
  user: { id: string; name: string }
  readOnly: boolean
}

/** Minimal pg-style query function (satisfied by `pool.query`). */
export type PoolQueryFn = (
  text: string,
  values?: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>

const verifyJwt = createVerifier({
  key: env.JWT_SECRET,
  algorithms: ['HS256'],
})

/**
 * Verify a hub JWT presented by a websocket client.
 * Pure function; throws on garbage, wrong secret or expired tokens.
 */
export function verifyCollabToken(token: string): HubTokenPayload {
  const payload = verifyJwt(token) as Partial<HubTokenPayload> | null
  if (!payload || typeof payload.sub !== 'string' || typeof payload.name !== 'string') {
    throw new Error('Invalid token payload')
  }
  return { sub: payload.sub, name: payload.name }
}

/** Parse a `ws:{workspaceId}:{docId}` document name. */
export function parseDocName(docName: string): { workspaceId: string | null; docId: string } {
  const parts = docName.split(':')
  if (parts[0] === 'ws' && parts.length === 3 && parts[1] && parts[2]) {
    return { workspaceId: parts[1], docId: parts[2] }
  }
  return { workspaceId: null, docId: docName }
}

/** Workspace binding per loaded document instance (set in onLoadDocument). */
const docWorkspaces = new WeakMap<Document, string>()

/**
 * Start the collab server bound to HOST:COLLAB_PORT, persisting document
 * state through the provided query function.
 */
export async function startCollab(query: PoolQueryFn): Promise<Server<CollabContext>> {
  const server = new Server<CollabContext>({
    port: env.COLLAB_PORT,
    address: env.HOST,
    async onAuthenticate({ token }) {
      const payload = verifyCollabToken(token)
      return { user: { id: payload.sub, name: payload.name }, readOnly: false }
    },
    async onLoadDocument({ document, documentName }) {
      const { workspaceId } = parseDocName(documentName)
      if (workspaceId) docWorkspaces.set(document, workspaceId)
      const result = await query('SELECT state FROM doc_states WHERE doc_name = $1', [
        documentName,
      ])
      const state = result.rows[0]?.state
      if (state instanceof Uint8Array) {
        Y.applyUpdate(document, new Uint8Array(state))
      }
    },
    async onStoreDocument({ document, documentName }) {
      const workspaceId = docWorkspaces.get(document) ?? parseDocName(documentName).workspaceId
      const update = Buffer.from(Y.encodeStateAsUpdate(document))
      await query(
        `INSERT INTO doc_states (doc_name, workspace_id, state, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (doc_name) DO UPDATE
           SET state = EXCLUDED.state,
               workspace_id = EXCLUDED.workspace_id,
               updated_at = now()`,
        [documentName, workspaceId, update],
      )
    },
  })

  await server.listen()
  console.log(`[hub] collab websocket listening on ws://${env.HOST}:${env.COLLAB_PORT}`)
  return server
}
