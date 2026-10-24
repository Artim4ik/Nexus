---
name: nexus-agent-orchestration
description: Drive NEXUS's real AI-agent integrations (Claude Code / Codex CLIs) and the task orchestration engine with subagents, approval gates, and git worktree isolation.
---

## Purpose

Create, dispatch, and supervise NEXUS agent tasks: three genuine subagent
roles (research / implementation / qa) executed as real headless CLI
processes, coordinated by the task engine with dependency tracking and human
approval gates.

## Trigger conditions

- Running, cancelling, retrying, or approving orchestrator tasks.
- Adding a new AgentAdapter for another installed agent CLI.
- Debugging why a task never launched or its output was lost.

## Required tools

- `apps/desktop/electron/agents/` — `AgentAdapter` interface, registry,
  `claude-code.ts` / `codex.ts` adapters (official headless CLI modes).
- `apps/desktop/electron/orchestrator/engine.ts` — task lifecycle + scheduler
  (`tick()`), `prompts.ts` role specs, `worktree.ts` git isolation.
- An installed agent CLI (`claude` or `codex`) authenticated on the machine.

## Execution steps

1. Check discovery: `AgentRegistry.discover()` reports installed CLIs,
   versions, and capabilities; capabilities derive from real `--help` probes.
2. Create tasks via `Orchestrator.createTask` or the closed-loop
   `createInvestigationTasks` (research → gated implementation → qa).
3. `tick()` promotes tasks: `pending` → (`awaiting_approval` when
   `needsApproval`) → `ready` → `running`; finished agents tick dependents.
4. Implementation tasks with `workspace-write` sandbox run inside a git
   worktree (`.nexus/worktrees/<taskId>`, branch `nexus/task-<id>`); merging
   back is a human action (`worktree.mergeWorktree`).
5. Consume events via `agent-event` / `task-changed` emissions; logs persist
   to the local DB (`task_events`, `agent_logs` tables).

## Safety limits

- Agent credentials stay inside the CLIs' own stores; NEXUS never reads,
   stores, or transmits them.
- Never disable the approval gate on tasks flagged `needsApproval`.
- On Windows always kill agent processes with the `killTree` helper
   (`taskkill /T /F`) — plain `child.kill()` orphans shell grandchildren.
- Read-only roles must keep the `read-only` sandbox (tool allowlists).

## Verification criteria

- `apps/desktop` vitest suite green (agents + orchestrator tests).
- A chain task completes end-to-end and the worktree contains the diff while
  the main checkout stays clean.

## Expected output

Task records with statuses/transitions, streamed agent events, final
`resultText` + `diff`, and worktree paths for review.
