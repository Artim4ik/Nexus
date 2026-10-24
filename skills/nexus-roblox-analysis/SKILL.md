---
name: nexus-roblox-analysis
description: Inspect live Roblox Studio projects through the official Studio MCP server and prepare safe, approval-gated edits with verified snapshots and rollback.
---

## Purpose

Read the real Studio DataModel (hierarchy, scripts, properties) through
Studio's built-in MCP server, and run NEXUS's safe-edit pipeline:
snapshot → classify → human approval → targeted apply → rollback.

## Trigger conditions

- Connecting to Roblox Studio from NEXUS (Integrations / Studio panels).
- Preparing or applying an `EditPlan` (script source changes, property
  updates, instance creation).
- Diagnosing "tool not found" errors from tool-name drift between Studio
  versions.

## Required tools

- `apps/desktop/electron/mcp/studio-client.ts` — MCP client
  (Streamable HTTP, default `http://127.0.0.1:43111/mcp`); operations
  resolve against the server's actual tool list with candidate fallbacks.
- `apps/desktop/electron/mcp/safe-edit.ts` — snapshot/verify/apply/rollback.
- Roblox Studio running with MCP enabled (Preferences → Studio → Enable
  MCP Server).

## Execution steps

1. `connect(url)`; `listTools()` confirms what this Studio build exposes.
2. Read via `getHierarchy` / `getInstance` / `getScriptSource` only.
3. Build an `EditPlan` (typed in `packages/shared/src/studio.ts`); call
   `prepareEdit` — it snapshots touched scripts and classifies every op
   (`benign` / `consequential` / `forbidden` via `classifyEdit`).
4. `forbidden` plans (e.g. `set_source` without a snapshot) are refused
   outright; `consequential` plans require explicit user confirmation before
   `applyEdit`, which re-verifies snapshot hashes to detect drift since
   prepare.
5. Failed applies roll back from the snapshot; `rollback(snapshotId)`
   restores any applied snapshot later.

## Safety limits

- Never rebuild/replace the DataModel; edits are instance+property targeted.
- Never delete unknown objects; deletions require explicit approval.
- Never overwrite a script without a verified pre-change snapshot.
- Never auto-publish or auto-apply AI-generated changes — human approval is
  mandatory for consequential edits.
- Team Create remains the authority for shared Studio editing; NEXUS never
  becomes a second live game-state sync system.

## Verification criteria

- MCP integration tests green against an in-process fake Studio server
  (prepare → drift → reject, apply → rollback paths).
- The project stays fully usable if NEXUS disconnects or crashes mid-edit.

## Expected output

Connection status with the server's real tool list, snapshots with content
hashes, classified plans, and audit trail (applied / rolled back).
