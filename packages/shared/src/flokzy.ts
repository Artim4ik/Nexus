import { z } from 'zod'

/**
 * Origin of resolved Flokzy credentials.
 */
export const FlokzyConfigSource = z.enum(['env', 'mcp.env', 'claude.json', 'manual'])
export type FlokzyConfigSource = z.infer<typeof FlokzyConfigSource>

/**
 * Resolved configuration for the Flokzy client.
 */
export const FlokzyConfig = z.object({
  apiKey: z.string().min(1),
  baseUrl: z.string().url().default('https://api.flokzy.com'),
  webUrl: z.string().url().default('https://flokzy.com'),
  source: FlokzyConfigSource.optional(),
})
export type FlokzyConfig = z.infer<typeof FlokzyConfig>

/**
 * Authenticated user & organization identity.
 */
export const FlokzyWhoAmI = z.object({
  userId: z.string(),
  organizationId: z.string(),
  email: z.string(),
  name: z.string().nullable().optional(),
  source: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  apiKeyName: z.string().nullable().optional(),
})
export type FlokzyWhoAmI = z.infer<typeof FlokzyWhoAmI>

/**
 * User reference in project/task responses.
 */
export const FlokzyUserRef = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  avatarUrl: z.string().nullable().optional(),
})
export type FlokzyUserRef = z.infer<typeof FlokzyUserRef>

/**
 * Project representation in Flokzy.
 */
export const FlokzyProject = z.object({
  id: z.string(),
  teamId: z.string().nullable().optional(),
  name: z.string(),
  description: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  status: z.string().default('planned'),
  targetDate: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  completedAt: z.string().nullable().optional(),
  leadId: z.string().nullable().optional(),
  lead: FlokzyUserRef.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  totalTasks: z.number().default(0),
  completedTasks: z.number().default(0),
})
export type FlokzyProject = z.infer<typeof FlokzyProject>

/**
 * Task label tag.
 */
export const FlokzyLabel = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string().nullable().optional(),
})
export type FlokzyLabel = z.infer<typeof FlokzyLabel>

/**
 * Work task in Flokzy (e.g. ENG-42).
 */
export const FlokzyTask = z.object({
  id: z.string(),
  identifier: z.string(),
  teamId: z.string().optional(),
  teamKey: z.string().optional(),
  number: z.number().optional(),
  title: z.string(),
  description: z.string().nullable().optional(),
  statusId: z.string().optional(),
  statusCategory: z.string().optional(),
  priority: z.number().default(0),
  estimate: z.number().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  creatorId: z.string().nullable().optional(),
  parentTaskId: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  endDate: z.string().nullable().optional(),
  completedAt: z.string().nullable().optional(),
  canceledAt: z.string().nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  labels: z.array(FlokzyLabel).default([]),
  assignee: FlokzyUserRef.nullable().optional(),
  project: z.object({ id: z.string(), name: z.string() }).nullable().optional(),
  subIssueCount: z.number().default(0),
  subIssueCompleted: z.number().default(0),
  linkCount: z.number().default(0),
})
export type FlokzyTask = z.infer<typeof FlokzyTask>

/**
 * Metadata representation of a knowledge page.
 */
export const FlokzyKnowledgePage = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  projectId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  tags: z.array(z.string()).default([]),
  status: z.string().default('active'),
  origin: z.string().default('human'),
  pinned: z.boolean().default(false),
  version: z.number().default(1),
  authorId: z.string().nullable().optional(),
  authorName: z.string().nullable().optional(),
  bodyChars: z.number().default(0),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  archivedAt: z.string().nullable().optional(),
  url: z.string().optional(),
})
export type FlokzyKnowledgePage = z.infer<typeof FlokzyKnowledgePage>

/**
 * Typed relationship between pages, projects or tasks.
 */
export const FlokzyKnowledgeEdge = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceTitle: z.string().optional(),
  kind: z.string(),
  targetType: z.string(), // 'page' | 'project' | 'task'
  targetId: z.string(),
  targetTitle: z.string().nullable().optional(),
  origin: z.string().optional(),
  createdAt: z.string().optional(),
})
export type FlokzyKnowledgeEdge = z.infer<typeof FlokzyKnowledgeEdge>

/**
 * Linked task reference inside a knowledge page.
 */
export const FlokzyKnowledgeLinkedTask = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  statusName: z.string().optional(),
  statusCategory: z.string().optional(),
  assigneeName: z.string().nullable().optional(),
  state: z.string().optional(),
})
export type FlokzyKnowledgeLinkedTask = z.infer<typeof FlokzyKnowledgeLinkedTask>

/**
 * Full knowledge page detail including markdown body and links.
 */
export const FlokzyKnowledgePageDetail = z.object({
  page: FlokzyKnowledgePage,
  body: z.string(),
  outgoing: z.array(FlokzyKnowledgeEdge).default([]),
  backlinks: z.array(FlokzyKnowledgeEdge).default([]),
  unresolvedWikilinks: z.array(z.string()).default([]),
  linkedTasks: z.array(FlokzyKnowledgeLinkedTask).default([]),
})
export type FlokzyKnowledgePageDetail = z.infer<typeof FlokzyKnowledgePageDetail>

/**
 * Search hit or summary for knowledge pages.
 */
export const FlokzyKnowledgeHit = z.object({
  id: z.string(),
  slug: z.string().optional(),
  title: z.string(),
  projectId: z.string().nullable().optional(),
  tags: z.array(z.string()).default([]),
  status: z.string().optional(),
  author: z.string().nullable().optional(),
  updatedAt: z.string().optional(),
  url: z.string().optional(),
  excerpt: z.string().optional(),
})
export type FlokzyKnowledgeHit = z.infer<typeof FlokzyKnowledgeHit>

/**
 * Context page summary for LLM briefing packages.
 */
export const FlokzyContextPage = z.object({
  id: z.string(),
  title: z.string(),
  excerpt: z.string().default(''),
  url: z.string().optional(),
  authorName: z.string().nullable().optional(),
  updatedAt: z.string().optional(),
})
export type FlokzyContextPage = z.infer<typeof FlokzyContextPage>

/**
 * Context change entry.
 */
export const FlokzyContextChange = z.object({
  kind: z.string().optional(),
  action: z.string().optional(),
  id: z.string().optional(),
  title: z.string().optional(),
  at: z.string().optional(),
  actorName: z.string().nullable().optional(),
})
export type FlokzyContextChange = z.infer<typeof FlokzyContextChange>

/**
 * Bounded knowledge context package assembled for projects or tasks.
 */
export const FlokzyKnowledgeContext = z.object({
  kind: z.string(), // 'project' | 'task'
  refId: z.string(),
  refTitle: z.string(),
  overview: z.string().default(''),
  pages: z.array(FlokzyContextPage).default([]),
  decisions: z.array(FlokzyContextPage).default([]),
  tasks: z.array(FlokzyKnowledgeLinkedTask).default([]),
  recentChanges: z.array(FlokzyContextChange).default([]),
  knownUncertainties: z.array(z.string()).default([]),
  generatedAt: z.string().optional(),
})
export type FlokzyKnowledgeContext = z.infer<typeof FlokzyKnowledgeContext>

/**
 * Payload for creating a new knowledge page in Flokzy.
 */
export const CreateFlokzyKnowledgePageInput = z.object({
  title: z.string().min(1),
  body: z.string(),
  tags: z.array(z.string()).optional(),
  projectId: z.string().optional(),
  parentId: z.string().optional(),
  pinned: z.boolean().optional(),
})
export type CreateFlokzyKnowledgePageInput = z.infer<typeof CreateFlokzyKnowledgePageInput>

