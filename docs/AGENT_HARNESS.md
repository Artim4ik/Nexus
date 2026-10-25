# Agent Prompts, Context and Tool Access

What every NEXUS agent run receives. Durable task state, checkpoints, crash recovery, cancellation and worktree isolation live in the orchestrator (`electron/orchestrator/*`, see commit `ae33b78` and `tests/orchestrator-*.test.ts`); this document covers the knowledge-side contract added on `feature/knowledge-mcp`.

## Prompt construction (per run)

1. **Role prompt** from the Agent Prompt Registry — workspace override if present, else the core template (`[nexus-<role> vN]` header, instructions, context policy, completion criteria, verification).
2. **Task** text.
3. **Context preamble** — workspace, connected folders, counts, recent knowledge titles with class/verification. Never file contents.
4. **Tools** — NEXUS MCP (+ Graphify MCP when graphs exist), retrieved on demand.

## Agent Prompt Registry (`electron/knowledge/prompt-registry.ts`)

- Four core templates: `nexus-orchestrator`, `nexus-research`, `nexus-implementation`, `nexus-qa` (texts from the product spec, plus graph-first guidance).
- Each version stores: role, instructions, context policy, tool list, completion criteria, verification requirements, author, timestamp. Stable id `nexus-<role>`, integer versions.
- Core templates are seeded once; editing a template in code creates a new core version on next start.
- Workspace overrides are new versions on top; **Restore** re-appends an older version as the newest override — history is never rewritten.
- Settings → Agent prompts: inspect, edit override, test (render the effective prompt), history, restore.
- Also exposed as MCP prompts, so external clients get the same policies.

**The registry grants nothing.** Permissions are enforced by the runtime: role sandbox (`ROLE_SPECS[role].sandbox` → Claude Code `--allowedTools` / Codex `--sandbox`), the MCP server's workspace scope, read-only folder access, and agent-writable knowledge classes.

## Knowledge classes

| kind | who writes | verified |
|---|---|---|
| `observation` | agents, people | only when a person verifies |
| `task_history` | agents, people | same |
| `agent_memory` | agents (per role) | never by agents |
| `source_fact`, `decision`, `preference` | people (UI) | person decides |

Entries keep citations (folderId, path, line, revision); a citation is flagged **stale** when the file's revision moved on or the file is gone. Identical entries are deduplicated.

## Not implemented here

- An execution-graph UI for subagents/tool calls/checkpoints.
- `nexus_create_task` / `nexus_get_task` / `nexus_publish_artifact` / `nexus_request_patch_review` MCP tools — orchestrator tasks live in `nexus.sqlite` and the Hub patch/review records, owned by the orchestrator/multiplayer code.
- Cross-session "continue yesterday's investigation" beyond what knowledge search + agent memory + the orchestrator's persisted tasks already give.
- Context compaction.
