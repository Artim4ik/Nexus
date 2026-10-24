/**
 * Collaboration workspace model (shared between desktop clients and the hub).
 *
 * Private agent credentials never travel through these structures.
 */
import { z } from 'zod'

export const MemberRole = z.enum(['owner', 'editor', 'viewer'])
export type MemberRole = z.infer<typeof MemberRole>

export const WorkspaceSummary = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  memberCount: z.number().int(),
})
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>

export const Member = z.object({
  userId: z.string(),
  displayName: z.string(),
  role: MemberRole,
  joinedAt: z.string(),
})
export type Member = z.infer<typeof Member>

export const Invitation = z.object({
  id: z.string(),
  code: z.string(),
  workspaceId: z.string(),
  workspaceName: z.string(),
  role: MemberRole,
  createdBy: z.string(),
  expiresAt: z.string(),
  usesLeft: z.number().int(),
})
export type Invitation = z.infer<typeof Invitation>

export const ActivityItem = z.object({
  id: z.string(),
  workspaceId: z.string(),
  actorId: z.string(),
  actorName: z.string(),
  kind: z.string(), // e.g. "task.done", "comment", "patch.ready"
  summary: z.string(),
  payload: z.record(z.string(), z.unknown()).optional(),
  ts: z.string(),
})
export type ActivityItem = z.infer<typeof ActivityItem>

export const NotificationKind = z.enum([
  'agent_task_done',
  'roblox_issue',
  'patch_ready',
  'investigation_updated',
  'comment_added',
])
export type NotificationKind = z.infer<typeof NotificationKind>

export const TeamNotification = z.object({
  id: z.string(),
  workspaceId: z.string(),
  kind: NotificationKind,
  title: z.string(),
  body: z.string(),
  link: z.string().optional(),
  ts: z.string(),
  read: z.boolean().default(false),
})
export type TeamNotification = z.infer<typeof TeamNotification>

export const Comment = z.object({
  id: z.string(),
  targetId: z.string(), // document/task/investigation id
  targetType: z.enum(['document', 'task', 'investigation', 'patch']),
  authorId: z.string(),
  authorName: z.string(),
  body: z.string(),
  createdAt: z.string(),
})
export type Comment = z.infer<typeof Comment>
