---
name: nexus-architecture
description: Navigate and extend the NEXUS monorepo architecture (desktop app, hub, shared protocol, Luau analyzer) without breaking module boundaries.
---

## Purpose

Orient inside the NEXUS codebase and place new code in the right layer:
Electron main process (`apps/desktop/electron`), React renderer
(`apps/desktop/src`), collaboration hub (`apps/hub`), shared protocol
(`packages/shared/src`), or Luau analysis (`packages/luau-analyzer/src`).

## Trigger conditions

- A change spans more than one app or package.
- Adding a new IPC channel, hub route, or shared type.
- "Where should X go?" questions about the NEXUS repo.

## Required tools

- Read access to `E:\Nexus` (pnpm workspace, `pnpm-workspace.yaml`).
- `packages/shared/src/ipc.ts` contract for desktop (renderer ↔ main).

## Execution steps

1. Identify the layer: UI-only → renderer; needs filesystem/processes/DB →
   Electron main; multi-user state → hub; pure Luau logic → luau-analyzer.
2. Any type crossing a process boundary goes in `packages/shared/src`
   (Zod schema + inferred type), imported as `@nexus/shared`.
3. New main-process capabilities: add a service module under
   `apps/desktop/electron/<domain>/`, expose it through typed IPC in
   `shared/ipc.ts` + preload bridge; never use `nodeIntegration` in the
   renderer.
4. New hub endpoints: extend `apps/hub/src/app.ts` with a Zod-validated
   route; auth via `requireAuth` / `requireWorkspaceRole` from
   `apps/hub/src/auth.ts`.
5. Run `pnpm -r typecheck` and the package's vitest suite before declaring
   done.

## Safety limits

- Never weaken Zod validation on hub request bodies or telemetry batches.
- Never import Electron modules from `packages/*` (they must stay portable).
- Never add a second source of truth for shared types (no local re-declares).

## Verification criteria

- `pnpm -r typecheck` passes.
- Affected package tests pass (`pnpm --filter <pkg> test`).
- No `any` leaks across the IPC contract.

## Expected output

A minimal diff in the correct layer, shared types updated in one place, and a
short note naming the layers touched.
