---
name: nexus-quality-assurance
description: Validate NEXUS changes and AI-generated patches — run targeted tests, review diffs for regressions, verify Studio edits, and report PASS/FAIL with evidence only.
---

## Purpose

Act as (and operate) the QA layer: review patches produced by the
implementation subagent or humans, run the relevant suites, and gate merges
and Studio applies on evidence.

## Trigger conditions

- An implementation task finished and produced a diff.
- Before a worktree merge or a Studio edit apply.
- A regression is suspected in a subsystem.

## Required tools

- Orchestrator QA role: `apps/desktop/electron/orchestrator/prompts.ts`
  (PASS/FAIL + evidence contract) dispatched read-only.
- Suites: `pnpm -r test` (shared, luau-analyzer, desktop, hub; hub
  integration additionally needs `HUB_TEST_DATABASE_URL` + Postgres).
- Studio verification: `apps/desktop/electron/mcp` (inspect-after-apply,
  snapshot rollback drills).

## Execution steps

1. Read the diff hunk-by-hunk: nil/edge cases, race conditions, off-by-one,
   permission boundaries, Luau instance/data-flow integrity.
2. Choose the minimal relevant suites by touched path (shared → all; hub
   routes → hub tests; electron → desktop tests; analyzer → its fixtures).
3. Run them; capture real output — never paraphrase results.
4. For Studio edits: verify the targeted instances post-apply, confirm
   untouched objects are byte-identical, and test the rollback path.
5. Verdict PASS only with green evidence; otherwise FAIL listing concrete
   failures; report back to the orchestrator (task engine records it).

## Safety limits

- Never mark PASS without executing the tests you cite.
- Never approve a Studio apply whose snapshot/drift check failed.
- Do not "fix" code while in the QA role — report, let implementation
  iterate.

## Verification criteria

- Verdict backed by pasted test output (suite names + pass counts).
- Zero regressions in adjacent suites for the touched layers.
- Rollback drill succeeded when Studio edits were involved.

## Expected output

A QA report: Verdict, Evidence (commands + output), Remaining risks,
Suggested follow-ups — recorded on the task and visible in the UI.
