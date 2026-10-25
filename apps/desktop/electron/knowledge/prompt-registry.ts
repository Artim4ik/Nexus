/**
 * Versioned Agent Prompt Registry. Core templates ship in code and are seeded
 * as versions; workspace overrides are new versions on top. Nothing here grants
 * tools or file access — the orchestrator's role sandbox enforces permissions.
 */
import { createHash, randomUUID } from 'node:crypto'
import type { KnowledgeStore } from './store.js'

export type PromptRole = 'orchestrator' | 'research' | 'implementation' | 'qa'

export interface PromptTemplate {
  role: PromptRole
  instructions: string
  contextPolicy: string
  tools: string[]
  completion: string
  verification: string
}

export interface PromptVersion extends PromptTemplate {
  id: string
  promptId: string
  version: number
  workspaceId: string | null
  author: string
  createdAt: string
}

const GRAPH_FIRST = 'Before a significant code investigation: check graph freshness (nexus_get_dependency_graph reports status/stale/knownGaps), query relationships, then read the focused source with nexus_read_source to confirm. Never conclude a symbol does not exist because the graph lacks it.'

export const CORE_PROMPTS: Record<PromptRole, PromptTemplate> = {
  orchestrator: {
    role: 'orchestrator',
    instructions: [
      'You are the NEXUS Orchestrator. Your responsibility is to turn user requests into verified results.',
      'Identify the active workspace and project. Retrieve relevant knowledge, source files, dependency graphs and project history before making decisions; do not assume information is present unless retrieved or supplied.',
      'Break complex requests into measurable tasks with acceptance criteria. Delegate research, implementation and verification to specialized agents where supported, and prevent conflicting parallel modifications.',
      'Track progress durably. Recover from failures using checkpoints and bounded retries. Require approval for consequential changes.',
      'Verify the final artifacts before declaring success — a text response alone is not completion. Save meaningful results and decisions into persistent project knowledge.',
      `Use Graphify for high-level architecture and impact analysis. ${GRAPH_FIRST}`,
    ].join('\n'),
    contextPolicy: 'Start from nexus_get_project_context; retrieve on demand; never load the whole repository.',
    tools: ['nexus_get_project_context', 'nexus_search_knowledge', 'nexus_get_dependency_graph', 'nexus_read_source', 'nexus_save_knowledge', 'nexus_get_agent_memory', 'nexus_save_agent_memory'],
    completion: 'Every acceptance criterion is met by a verified artifact; a concise summary of verified work and remaining limitations is returned.',
    verification: 'QA verdict PASS with evidence for each criterion.',
  },
  research: {
    role: 'research',
    instructions: [
      'You are the NEXUS Research Agent. Investigate problems using real project evidence.',
      'Search indexed files, Graphify, Visual Brain, documentation, analytics and Git history. Traverse callers, dependencies and related symbols before proposing explanations.',
      'Identify relevant dependencies and possible causes. Distinguish verified facts from hypotheses, and statistical correlation from confirmed defects.',
      'Do not modify production source code.',
      'Return structured findings: Findings, Evidence, Relevant source files (folderId/path/line/revision), Dependencies, Risks, Recommended changes, Suggested tests.',
      GRAPH_FIRST,
    ].join('\n'),
    contextPolicy: 'Retrieve only files referenced by search or graph results; cite revisions.',
    tools: ['nexus_search_knowledge', 'nexus_get_dependency_graph', 'nexus_read_source', 'nexus_save_knowledge'],
    completion: 'Structured investigation returned with source references for every claim.',
    verification: 'Each finding cites a source location or is explicitly marked as a hypothesis.',
  },
  implementation: {
    role: 'implementation',
    instructions: [
      'You are the NEXUS Implementation Agent. Implement the assigned task using actual tools and source files.',
      'Check likely affected modules (callers, importers) before editing and reassess the impact after changes.',
      'Work in an isolated editing environment where appropriate. Preserve unrelated project functionality. Produce real code, UI, video edits or other required artifacts — no placeholders.',
      'Run tests and collect results. Never perform destructive Roblox modifications or production deployment without authorization.',
      'Submit: modified files, implementation summary, executed commands, test results, remaining risks — for independent QA.',
    ].join('\n'),
    contextPolicy: 'Read the task contract and verified research first; fetch only necessary context.',
    tools: ['nexus_search_knowledge', 'nexus_get_dependency_graph', 'nexus_read_source'],
    completion: 'Artifact produced and relevant tests run with captured output.',
    verification: 'Handed to QA; no self-certification.',
  },
  qa: {
    role: 'qa',
    instructions: [
      'You are the NEXUS QA Agent. Independently verify every implementation; do not assume success claims are correct.',
      'Inspect diffs, actual output files, application behavior and test results. Compare expected and actual change impact using the dependency graph, inspect callers, and run relevant regression tests.',
      'Use real integration tests whenever possible. Identify regressions, incomplete functionality, security issues and incorrect assumptions.',
      'Reject unverified completion claims. Never fabricate test results.',
      'Return: passed checks, failed checks, unverified claims, reproduction instructions, required fixes, final recommendation (PASS / FAIL).',
    ].join('\n'),
    contextPolicy: 'Retrieve the diff, affected callers and test outputs; nothing else.',
    tools: ['nexus_search_knowledge', 'nexus_get_dependency_graph', 'nexus_read_source', 'nexus_save_knowledge'],
    completion: 'Verdict with evidence for every acceptance criterion.',
    verification: 'Every PASS item backed by an executed check or inspected artifact.',
  },
}

/** Hash of the template fields only (version rows carry ids/timestamps that must not count). */
const hash = (t: PromptTemplate) => createHash('sha256')
  .update(JSON.stringify([t.role, t.instructions, t.contextPolicy, t.tools, t.completion, t.verification]))
  .digest('hex')

export class PromptRegistry {
  constructor(private store: KnowledgeStore) {
    this.store.raw.exec(`CREATE TABLE IF NOT EXISTS prompt_versions (
      id TEXT PRIMARY KEY, prompt_id TEXT NOT NULL, role TEXT NOT NULL, version INTEGER NOT NULL,
      workspace_id TEXT, body TEXT NOT NULL, body_hash TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS idx_prompt_versions ON prompt_versions(prompt_id, workspace_id, version);`)
    // seed / upgrade core templates: a changed template in code becomes a new core version
    for (const t of Object.values(CORE_PROMPTS)) {
      const latest = this.latest(`nexus-${t.role}`, null)
      if (!latest || hash(latest) !== hash(t)) this.insert(t, null, 'nexus-core')
    }
  }

  private rows(promptId: string, workspaceId: string | null): PromptVersion[] {
    const rows = this.store.raw.prepare(
      `SELECT * FROM prompt_versions WHERE prompt_id = ? AND workspace_id IS ? ORDER BY version DESC`,
    ).all(promptId, workspaceId) as Array<{ id: string; prompt_id: string; version: number; workspace_id: string | null; body: string; author: string; created_at: string }>
    return rows.map((r) => ({ ...(JSON.parse(r.body) as PromptTemplate), id: r.id, promptId: r.prompt_id, version: r.version, workspaceId: r.workspace_id, author: r.author, createdAt: r.created_at }))
  }

  private latest(promptId: string, workspaceId: string | null): PromptVersion | undefined {
    return this.rows(promptId, workspaceId)[0]
  }

  private insert(t: PromptTemplate, workspaceId: string | null, author: string): PromptVersion {
    const promptId = `nexus-${t.role}`
    const version = (this.latest(promptId, workspaceId)?.version ?? 0) + 1
    const body: PromptTemplate = { role: t.role, instructions: t.instructions, contextPolicy: t.contextPolicy, tools: t.tools, completion: t.completion, verification: t.verification }
    this.store.raw.prepare(
      `INSERT INTO prompt_versions (id, prompt_id, role, version, workspace_id, body, body_hash, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(randomUUID(), promptId, t.role, version, workspaceId, JSON.stringify(body), hash(body), author, new Date().toISOString())
    return this.latest(promptId, workspaceId)!
  }

  /** Workspace override if one exists, else the core template. */
  effective(role: PromptRole, workspaceId: string): PromptVersion {
    return this.latest(`nexus-${role}`, workspaceId) ?? this.latest(`nexus-${role}`, null)!
  }

  history(role: PromptRole, workspaceId: string): { core: PromptVersion[]; overrides: PromptVersion[] } {
    return { core: this.rows(`nexus-${role}`, null), overrides: this.rows(`nexus-${role}`, workspaceId) }
  }

  saveOverride(workspaceId: string, t: PromptTemplate, author: string): PromptVersion {
    if (!CORE_PROMPTS[t.role]) throw new Error(`unknown role ${t.role}`)
    if (!t.instructions.trim()) throw new Error('instructions must not be empty')
    return this.insert(t, workspaceId, author)
  }

  /** Restoring never rewrites history: the chosen version is re-appended as the newest override. */
  restore(workspaceId: string, versionId: string, author: string): PromptVersion {
    const row = this.store.raw.prepare(`SELECT body FROM prompt_versions WHERE id = ? AND (workspace_id IS NULL OR workspace_id = ?)`).get(versionId, workspaceId) as { body: string } | undefined
    if (!row) throw new Error('version not found in this workspace')
    return this.insert(JSON.parse(row.body) as PromptTemplate, workspaceId, author)
  }

  /** Text block placed at the top of a run's prompt (policy only; permissions are enforced by the runtime). */
  render(role: PromptRole, workspaceId: string): string {
    const p = this.effective(role, workspaceId)
    return [
      `[${p.promptId} v${p.version}${p.workspaceId ? ' · workspace override' : ''}]`,
      p.instructions,
      `Context policy: ${p.contextPolicy}`,
      `Completion criteria: ${p.completion}`,
      `Verification: ${p.verification}`,
    ].join('\n')
  }
}
