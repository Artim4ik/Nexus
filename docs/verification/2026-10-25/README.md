# Verification — 2026-10-25

Commands were run in `E:\Nexus` on 2026-10-25 (Europe/Bucharest). Combined stdout/stderr is saved in the linked text files. On Windows, `./node_modules/.bin/...` was invoked through the installed `.cmd` shim using `cmd.exe`; `npx` used the installed workspace Vitest. No source/test edits or dependency installation were performed for this documentation task.

The checkout was already dirty and other work continued during verification. HEAD at the initial read was `cfb5756bdc673ed429c282b2506fb7755db769db`; [source-state.txt](source-state.txt) records HEAD and modified/untracked source/test files at evidence collection, after the separate video-UI commit landed. GUI tests launched the existing `apps/desktop/out/` app; no build or installer check was run here. Results must not be attributed to a single clean checkout or to the installer.

## Required commands and output

Each row is an independently executed command from the listed directory. Desktop and hub reruns outside sandbox were necessary for real CLI/network, Electron, Studio and embedded PostgreSQL access. Failed attempts have been retained.

| Directory | Command | Exit | Captured output / result |
|---|---|---|---|
| `apps/desktop` | `./node_modules/.bin/vitest run` (sandbox) | 1, interrupted | [desktop.txt](desktop.txt): partial output; CLI DNS failure and recovery failure observed; stopped before completion, no aggregate result |
| `apps/desktop` | `./node_modules/.bin/vitest run` (outside sandbox) | 1 | [desktop-unsandboxed.txt](desktop-unsandboxed.txt): 70 passed, 1 failed, 18 unhandled errors |
| `packages/shared` | `npx vitest run` | 0 | [shared.txt](shared.txt): 12 passed |
| `packages/luau-analyzer` | `npx vitest run` | 0 | [luau-analyzer.txt](luau-analyzer.txt): 47 passed |
| `apps/hub` | `./node_modules/.bin/vitest run` (sandbox) | 1 | [hub.txt](hub.txt): PostgreSQL WAL rename permission failure; 16 passed, 12 skipped; failed setup/teardown |
| `apps/hub` | `./node_modules/.bin/vitest run` (outside sandbox) | 1 | [hub-unsandboxed.txt](hub-unsandboxed.txt): 39 passed, but suite cleanup failed with `EBUSY` |
| `apps/hub` | `./node_modules/.bin/vitest run` (outside sandbox, repeat) | 0 | [hub-retry.txt](hub-retry.txt): 39 passed, all test files passed |
| `roblox/nexus-telemetry` | `lune run tests/events.test.luau` | 0 | [telemetry-events.txt](telemetry-events.txt): 21 checks passed |
| `roblox/nexus-telemetry` | `lune run tests/client.test.luau` | 0 | [telemetry-client.txt](telemetry-client.txt): 7 checks passed |
| `roblox/nexus-telemetry` | `lune run tests/server.test.luau` | 0 | [telemetry-server.txt](telemetry-server.txt): 15 checks passed |
| `apps/desktop` | `./node_modules/.bin/tsc --noEmit -p tsconfig.json` | 0 | [desktop-tsc.txt](desktop-tsc.txt): empty output, no diagnostics |
| `apps/desktop` | `./node_modules/.bin/tsc --noEmit -p tsconfig.json` (repeat) | 0 | [desktop-tsc-final.txt](desktop-tsc-final.txt): empty output, no diagnostics |

Additional full desktop run: `./node_modules/.bin/vitest run --reporter=verbose`, outside sandbox, **exit 1**. [desktop-verbose.txt](desktop-verbose.txt) records **70 passed, 1 failed and 17 unhandled errors**, including individual assertions and live-service logs.

The requested desktop typecheck is only `-p tsconfig.json`. The package's broader typecheck script and root `pnpm typecheck` were not run.

## How to interpret the results

The main aggregate uses one completed full Vitest run per package: desktop 70 passed / 1 failed, shared 12 passed, analyzer 47 passed, hub 39 passed. Thus **168 passed, 1 failed**, with the desktop unhandled errors additionally reported. Lune has **43 passing checks** (21 + 7 + 15). Retries and subset results are not added to these totals.

The verbose desktop output confirms:

| Test file | Passing assertions | Scope / caveat |
|---|---|---|
| `tests/e2e-app.test.ts` | 6/6 | Real Electron app navigation/editing/discovery, using existing build |
| `tests/two-instance.e2e.test.ts` | 3/3 | Separate Electron profiles, real hub/embedded PG: join, text/presence, shared task record |
| `tests/orchestrator-lifecycle.test.ts` | 3/3 | Real fixture-agent OS processes, cancellation and interrupted-task recovery |
| `tests/orchestrator-recovery.test.ts` | 4/4 | Fixture processes, retry and SQLite restoration; unhandled closed-database rejections remain |
| `tests/video-nl.test.ts` | 17/17 | Deterministic parser and spawned fixture-agent responses, not live model reasoning |
| `tests/studio-stdio.test.ts` | 3/3 | Real stdio bridge: connected, 28 tools discovered, DataModel hierarchy returned, operation names resolved |
| `tests/nl-video-real.test.ts` | 1/2 | Live Claude returned clips, but `landscape` did not equal expected `tiktok`; deterministic guard passed |

The two-instance shared-record test posts an `agent_task` directly through the hub API; it does not execute a live coding agent. Neither same-machine GUI nor protocol E2E is a test on two physical PCs.

Hub REST integration boots embedded PostgreSQL without an external database URL. The separate `sync.test.ts` integration block is still gated on `HUB_TEST_DATABASE_URL`; it was not executed here. The 39-test green result must not be presented as proof that every gated integration ran.

Live Studio evidence covers discovery/reads and resolution/refusal of operation names. Safe-edit tests use an in-process MCP server; live writes/rollback were not established by this run.

The verbose FFmpeg log reports `ffmpeg`, `ffprobe`, `canBurnCaptions: true`, `encoder: libx264`, and the real scene/export assertions passed. Earlier documentation claiming the machine necessarily lacked these capabilities is stale.

The historical vision probe artifact was read, not rerun, and is excluded from fresh verification totals. Builds, packaging, installer smoke, real gameplay telemetry, real user-configuration edits and physical two-PC acceptance were not checked.

## Exact summary excerpts

The following excerpts are copied from the captured output; full files above include warnings, failed assertions and stack traces.

### desktop-unsandboxed

```text
 Test Files  1 failed | 13 passed (14)
      Tests  1 failed | 70 passed (71)
     Errors  18 errors
   Start at  16:40:59
   Duration  85.33s (tests 90%, import 9%, transform 1%)
```

### desktop-verbose

```text
 Test Files  1 failed | 13 passed (14)
      Tests  1 failed | 70 passed (71)
     Errors  17 errors
   Start at  16:43:22
   Duration  103.27s (tests 90%, import 10%)
```

### shared

```text
 Test Files  2 passed (2)
      Tests  12 passed (12)
   Start at  16:37:23
   Duration  1.15s (import 69%, transform 25%, worker 3%, tests 3%)
```

### luau-analyzer

```text
 Test Files  3 passed (3)
      Tests  47 passed (47)
   Start at  16:37:22
   Duration  794ms (transform 54%, import 29%, tests 11%, worker 6%)
```

### hub-retry

```text
 Test Files  5 passed (5)
      Tests  39 passed (39)
   Start at  16:40:04
   Duration  24.81s (tests 54%, import 45%, transform 1%)
```

### Lune

```text
events.test: all 21 checks passed
client.test: all 7 checks passed
server.test: all 15 checks passed
```
