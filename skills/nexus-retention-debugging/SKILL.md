---
name: nexus-retention-debugging
description: Run the closed-loop retention investigation — funnel drop-off → event→script mapping → Research/Implementation/QA subagents → human-approved fix — and keep confirmed defects separate from statistical hypotheses.
---

## Purpose

Diagnose player drop-off (e.g. "players stop at Tutorial Step 4") through
the full NEXUS loop: measured funnel → linked gameplay code → AI diagnosis →
gated fix → verification.

## Trigger conditions

- A funnel step shows abnormal abandonment in LiveOps.
- An investigation needs creating, advancing, or closing.
- Distinguishing a confirmed defect from a statistical hypothesis.

## Required tools

- Funnel math: `packages/shared/src/funnel.ts` (`computeFunnel`,
  `cohortBy`, `dayKey`) — order-sensitive, tested.
- Telemetry: `packages/shared/src/telemetry.ts` schemas, hub ingestion
  (`apps/hub/src/app.ts` telemetry routes), Luau client
  `roblox/nexus-telemetry`.
- Event→code mapping: `packages/luau-analyzer` `tracks` edges (analytics
  event → emitting files) plus stored graphs in the desktop DB.
- Orchestrator: `createInvestigationTasks` in
  `apps/desktop/electron/orchestrator/engine.ts`.

## Execution steps

1. Quantify: pull the funnel from the hub (`.../telemetry/funnel`) or local
   data; note step reach, drop rate, and cohort slices (`cohortBy`).
2. Map: resolve the failing event name to graph nodes via `tracks` edges;
   list candidate scripts/localscripts and their callers.
3. Delegate: `createInvestigationTasks` fans out research (read-only) →
   implementation (worktree, approval-gated) → qa, embedding the measured
   stats and linked code into each prompt.
4. Evidence bar: research must label findings CONFIRMED DEFECT vs
   STATISTICAL HYPOTHESIS vs UNVERIFIED; do not promote a hypothesis to a
   fix without confirming signals (error events, repro, code path).
5. Approve → apply through the Studio safe-edit pipeline → verify → track
   post-release funnel movement for the affected step.

## Safety limits

- Never auto-apply the fix; the implementation gate + Studio approval are
  two distinct human checkpoints.
- Fixes land in a worktree first; merging is a human action.
- Do not correlate players across sessions beyond Roblox-compliant cohort
  keys (session-scoped GUIDs).

## Verification criteria

- Investigation record walks open → diagnosing → fix_ready → verified with
  linked task ids.
- QA verdict PASS with evidence attached before any apply.
- Post-release funnel re-query shows the delta (or documents its absence).

## Expected output

Funnel numbers, mapped code paths, subagent reports + diff, QA verdict,
approval trail, and post-release measurement.
