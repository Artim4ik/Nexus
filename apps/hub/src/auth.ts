/**
 * Password hashing, JWT payload typing, workspace-role guards and
 * secret generators (invite codes, ingest keys).
 */
import bcrypt from 'bcryptjs'
import { randomBytes, randomInt } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { FastifyJWT } from '@fastify/jwt'
import type { MemberRole } from '@nexus/shared'
import { db } from './db/index.js'
import { memberships } from './db/schema.js'

/** Claims carried by every hub JWT (REST auth and collab websocket auth). */
export interface HubTokenPayload {
  sub: string
  name: string
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: HubTokenPayload
    user: HubTokenPayload
  }
}

/** Numeric rank for the role hierarchy: owner > editor > viewer. */
export const ROLE_RANK: Record<MemberRole, number> = {
  viewer: 0,
  editor: 1,
  owner: 2,
}

/** True when `role` satisfies a route requiring at least `minRole`. */
export function roleAtLeast(role: MemberRole, minRole: MemberRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minRole]
}

const BCRYPT_ROUNDS = 10

/** Hash a plaintext password (bcrypt, 10 rounds). */
export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS)
}

/** Constant-time password check against a stored bcrypt hash. */
export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash)
}

const INVITE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

/** Random nanoid-style invite code (default 10 chars, unambiguous alphabet). */
export function generateInviteCode(length = 10): string {
  let code = ''
  for (let i = 0; i < length; i++) {
    code += INVITE_ALPHABET[randomInt(0, INVITE_ALPHABET.length)]
  }
  return code
}

/** 43-char url-safe secret ingest key (32 bytes of entropy, base64url). */
export function generateIngestKey(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * Fastify preHandler: reject requests without a valid Authorization bearer JWT.
 * On success `request.user` is the decoded {@link HubTokenPayload}.
 */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  try {
    await request.jwtVerify()
  } catch {
    await reply.code(401).send({ error: 'Unauthorized' })
  }
}

export interface RequireWorkspaceRoleOptions {
  /** Where to read the workspace id from: route `params.id` (default) or `body.workspaceId`. */
  source?: 'params' | 'body'
}

/**
 * Fastify preHandler factory: enforce that the caller is a member of the
 * workspace with at least `minRole` (owner > editor > viewer).
 * Must run after {@link requireAuth}.
 */
export function requireWorkspaceRole(
  minRole: MemberRole,
  options: RequireWorkspaceRoleOptions = {},
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  const source = options.source ?? 'params'
  return async (request, reply) => {
    const workspaceId =
      source === 'params'
        ? (request.params as { id?: string } | undefined)?.id
        : (request.body as { workspaceId?: string } | undefined)?.workspaceId
    if (!workspaceId) {
      await reply.code(400).send({ error: 'Missing workspace id' })
      return
    }
    if (!request.user?.sub) {
      await reply.code(401).send({ error: 'Unauthorized' })
      return
    }
    const [membership] = await db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, request.user.sub)))
    if (!membership) {
      await reply.code(403).send({ error: 'Not a member of this workspace' })
      return
    }
    if (!roleAtLeast(membership.role, minRole)) {
      await reply.code(403).send({ error: `Requires ${minRole} role or higher` })
    }
  }
}
