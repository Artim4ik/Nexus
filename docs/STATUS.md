# NEXUS Implementation Status

Status as of **2026-10-25**, based on commands run in `E:\Nexus`. Full command output, exit codes and rerun history are in [verification/2026-10-25](verification/2026-10-25/README.md). Results cover the working tree, including pre-existing uncommitted changes; they are not a clean-checkout or installer certification.

## Test evidence

**The requested full green run was not reproduced.** The desktop command finished with a failed live video-NL assertion and unhandled SQLite rejections. Passing assertions in an affected suite do not make the command green.

| Suite | Observed result | Command (from the listed directory) |
|---|---|---|
| `apps/desktop` | **70 passed, 1 failed; 18 unhandled errors; exit 1** | `./node_modules/.bin/vitest run` |
| `packages/shared` | **12 passed; exit 0** | `npx vitest run` |
| `packages/luau-analyzer` | **47 passed; exit 0** | `npx vitest run` |
| `apps/hub` | **39 passed; exit 0** on rerun | `./node_modules/.bin/vitest run` |
| `roblox/nexus-telemetry` — events | **21 checks passed; exit 0** | `lune run tests/events.test.luau` |
| `roblox/nexus-telemetry` — client | **7 checks passed; exit 0** | `lune run tests/client.test.luau` |
| `roblox/nexus-telemetry` — server | **15 checks passed; exit 0** | `lune run tests/server.test.luau` |
| `apps/desktop` — TypeScript | **exit 0, no diagnostics** | `./node_modules/.bin/tsc --noEmit -p tsconfig.json` |

Vitest totals from these completed runs: **168 passed, 1 failed**, plus desktop unhandled errors. Lune: **43 checks passed**. A full desktop rerun with `--reporter=verbose` again reported **70 passed, 1 failed**, with **17 unhandled errors** and exit 1. Reruns are not added to the totals.

The detailed desktop output confirms GUI E2E **6/6**, two-instance GUI E2E **3/3**, orchestrator lifecycle **3/3**, recovery **4/4 assertions**, video-nl **17/17**, and live Studio stdio **3/3**. Recovery's unhandled SQLite rejections remain a failure of the overall command. The live video-NL file has **1 passed, 1 failed**. These subsets are already included in the desktop total.

Hub includes unit checks, REST integration using embedded PostgreSQL, and two-client multiplayer E2E. Docker is not required for these embedded runs. The separate integration block in `apps/hub/tests/sync.test.ts` remains gated on `HUB_TEST_DATABASE_URL`; the command without that variable does not exercise it. The green aggregate does not establish coverage of that block.

## Feature status and evidence boundaries

- **Agent adapters** — Claude Code and Codex use their headless CLIs. `ClaudeCodeAdapter.run` sends the prompt through stdin and closes it, avoiding shell quoting of multiline prompts. `CodexAdapter.run` still passes the prompt as an argument and uses `stdio: ['ignore', 'pipe', 'pipe']` so an open stdin cannot block execution. Both adapters must not be described as using stdin prompts. Adapter parsing/process tests and discovery are in `tests/agents.test.ts`; the live video test reached Claude but failed its export-format assertion.
- **Orchestrator** — dependency graphs, approval gates, worktrees, cancellation, retry and persisted logs are implemented. `tests/orchestrator-lifecycle.test.ts` covers interrupted-task recovery. `tests/orchestrator-recovery.test.ts` covers distinct role PIDs, cancellation/dependents, crash/retry and a new orchestrator over the same SQLite database; see the detailed run for assertion results and unhandled rejections. ScriptAdapter processes in these tests are fixtures, not live Claude/Codex reasoning.
- **Multiplayer sync** — `electron/sync/sync-service.ts` implements a SQLite outbox/cache, mutation IDs, version conflicts, initial pull, event-cursor replay and WebSocket updates. When no global WebSocket exists, Electron main can load the installed `ws` implementation; periodic pull also reconciles records. Main-process task changes enqueue `agent_task` summaries; completion publishes workspace events and implementation diffs can be uploaded for review. See `electron/main/index.ts` and hub two-client tests. A live coding-agent run through to a teammate's GUI is not established by the shared-record test.
- **Two-instance GUI E2E** — `tests/two-instance.e2e.test.ts` launches separate Electron profiles against a real hub with embedded PostgreSQL. It checks workspace joining, CRDT text propagation with presence, and a shared agent-task record appearing in the second GUI. That record is posted by the test through the hub API, not created by a live agent. This is same-machine acceptance, not two physical PCs.
- **Second Brain** — Tiptap/Hocuspocus collaborative documents, IndexedDB offline cache, markdown bootstrap, wikilinks/backlinks and textarea fallback are implemented; collab-editor and GUI tests cover the paths stated in those tests.
- **Studio MCP** — stdio through `%LOCALAPPDATA%\Roblox\mcp.bat` is the default transport; custom HTTP transport remains available. `tests/studio-stdio.test.ts` performs live discovery, hierarchy reading and tool-name resolution. The safe-edit/rollback suite uses an in-process MCP server. Live read/discovery success does not verify every live write or rollback operation; unexposed operations are refused.
- **Video Studio / video-NL** — FFmpeg probing, scene detection, timeline export and caption handling have real-binary tests. `tests/video-nl.test.ts` covers RU/EN deterministic edits, schema/timeline validation, spawned fixture-agent replies, invalid output and timeout refusal. The live Claude test returned clips but left the format as `landscape` when `tiktok` was expected: this remains a failure. Video UI and IPC contain deterministic and agent edit actions in the inspected working tree; this run does not establish a GUI-to-export NL flow.
- **UI Generator** — local image analysis, editable UI trees, Luau emission and JSON extraction are covered by `tests/uigen.test.ts`. An on-disk [vision probe result](../apps/desktop/tests/vision-live-probe.result.txt) records a successful Codex vision run; it was not rerun by the commands above and is not counted as a fresh live check.
- **Visual Brain** — the Luau analyzer suite covers require resolution, remotes, datastore/analytics edges and comment/string immunity.
- **Local LiveOps** — local SQLite ingest, funnel computation, event counts and glossary round trips are covered by `tests/local-liveops.test.ts`. Local telemetry analysis does not require the collaboration hub; hub-backed multiplayer still requires PostgreSQL.
- **Skills / prompts / hooks** — the inspected `electron/main/skills-manager.ts` scans Claude skills, Codex prompts and project skills, supports `.disabled` renames and exposes hooks read-only. Agent discovery is GUI-tested; editing/toggling real user configuration was not exercised by this verification.
- **Roblox telemetry** — event registry/validation, client batching/mirroring and server batching/retry have the Lune results above. `AutoInstrument` provides deep-action hooks in source; Lune checks do not constitute live Roblox gameplay acceptance.

## Outstanding work / limitations

- Resolve the live video-NL format failure and recovery's unhandled `The database connection is not open` rejections, then rerun the entire desktop command. No code or test fixes were made in this documentation task.
- Two physical PCs and real network interruptions still need acceptance using [TWO-PC-GUIDE.md](TWO-PC-GUIDE.md); same-machine GUI/protocol E2E coverage already exists.
- Vision-agent output is environment-dependent; fresh live verification remains separate from the deterministic suite and historical probe artifact.
- Transcription currently has a faster-whisper availability probe and SRT import; an Auto-captions UI is not implemented in the inspected Video view.
- A `kanban` document kind exists, but Second Brain renders it through the text fallback; a board UI remains unfinished.
- In-app merge UI remains absent; `mergeWorktree` exists and worktree branches can be merged manually.
- Open Cloud Analytics sync and macOS/Linux packaging remain outside the implemented Windows workflow inspected here.
- Initial hub execution inside sandbox failed at PostgreSQL WAL initialization; an unsandboxed attempt passed assertions but failed cleanup with `EBUSY`; the next complete attempt exited successfully. These failures remain in the evidence report.
- FFmpeg capabilities depend on the selected binary. The detailed run records the actual resolver output; old claims that this machine necessarily lacks libx264/libass are not retained.

## Build artifacts

`apps/desktop/release/NEXUS-Setup-0.1.0-x64.exe` and `apps/desktop/out/main/index.js` exist on disk. GUI E2E launches the existing `out/` app; the commands above do not rebuild or verify the installer. No fresh packaging, code-signing or installer smoke claim is made.

## Integrated build verification (`integration/knowledge-mcp` = main `e93289c` + `feature/knowledge-mcp`, 2026-10-25)

Merge conflicts: only `docs/STATUS.md` (kept main's rewrite, appended this section). `main/index.ts`, `preload/index.ts`, `shared/ipc.ts`, `claude-code.ts` (stdin prompts + `mcp__nexus` allowed tools) merged automatically; both sides' features verified below.

| Suite | Result |
|---|---|
| Desktop (`vitest run`, 23 files) | **99 passed, 4 skipped, 0 failed** — skips are the opt-in real-model tests, run separately below |
| Hub | **39/39** |
| Shared | **12/12** |
| Luau analyzer | **47/47** |
| Lune telemetry | **43/43** (client 7, events 21, server 15) |
| TypeScript | **0 errors in all four packages** (`pnpm -r typecheck`) after the hardening pass below |

Real integrations, run against the merged code:

| Workflow | Evidence | Result |
|---|---|---|
| Add folder in UI, index, search, source preview | `knowledge-app.e2e` (built app) | pass |
| Fresh Claude Code session reads indexed knowledge | `mcp-clients.e2e` + `graphify` opt-in (`NEXUS_E2E_AGENTS=1`) | pass |
| Second independent conversation retrieves saved knowledge | `mcp-clients.e2e` opt-in | pass |
| Codex via NEXUS MCP | registration in Codex config verified; a live Codex conversation was **not** verified — the ChatGPT account hit its usage limit | unverified |
| Graphify graph generate + query (NEXUS MCP and Graphify MCP) | `graphify.test` (real graphifyy 0.9.95) | pass |
| Real three-agent task (research → implementation in worktree → QA) | `real-agents.e2e` opt-in, real `claude -p` runs with NEXUS MCP attached | pass |
| Recover an interrupted real agent task | `real-agents.e2e` opt-in: crash → parked failed → retry → done | pass (after fix) |
| Share knowledge between two authenticated clients | `knowledge-share.e2e` (real embedded-PG hub) | pass |
| Multiplayer workspace/CRDT/presence/shared records | `two-instance.e2e` (two Electron instances) | pass (1 intermittent launch failure in 1 of 3 full runs; passes alone and in reruns) |
| Video Studio AI interface | `video-ui.e2e` (built app): import → scenes → highlights → NL edit → real Claude edit (`NEXUS_REAL_AI=1`) → 1080×1920 MP4 verified by ffprobe; `nl-video-real` | pass (after fixes) |
| Real Roblox Studio MCP | `studio-stdio` live against "FPV GAME" (two Studio instances open), read-only hierarchy | pass (after fix) |

Bugs found and fixed during integration (all in shipped code, each with a test):
- Studio MCP: `studio_id` was not sent to most tools and the first instance (a start page with no place) was picked → every hierarchy call failed when several Studios were open.
- Video: Detect scenes and Export always failed in the app (`projectAssetPath` read the asset registry as strings, it stores objects → ffprobe received `[object Object]`).
- Video: single-clip exports failed on older ffmpeg (`concat=n=1` rejected).
- Video NL: agent edits silently ignored format requests ("vertical", "9:16").
- Orchestrator: Retry left a lone task `pending` forever (nothing called `tick()`).

Packaging: `apps/desktop/release/NEXUS-Setup-0.1.0-x64.exe` (155 MB, unsigned, default icon) built from the integrated code. Silent install (`/S /D=…`, 34 s) → installed copy passed `packaged.e2e` (startup, internal MCP from `app.asar`, Graphify discovery, persistence across restart, bundled MCP for external clients without Node) → silent uninstall removed files, HKCU uninstall entry and desktop shortcut.

### Hardening pass (2026-10-25, after integration)

- Typecheck: `packages/shared` dropped an unused `node` types entry; `luau-analyzer` now declares `@nexus/shared` (workspace) and `@types/node`; the collab-editor test is checked by the DOM/JSX project; two-instance test declares `window`.
- Two-instance launch: each retry uses a fresh profile and closes a half-started instance (a stuck first launch held the profile lock and failed all retries). Not reproduced in 4 loops + 2 reruns afterwards; first-launch cause unproven.
- Repeatability: knowledge/MCP, Graphify, orchestrator (incl. recovery + lifecycle), agent adapters, prompt registry, Studio safe-edit suites: 5/5 identical runs (33 passed, 1 opt-in skipped).
- Independent security review (read-only reviewer agent) → fixed:
  - Graphify ran `python -m` with the user's folder as cwd (a repo `json.py`/`graphify/` would execute) → `-I` + cwd in NEXUS storage.
  - Codex prompt was passed through cmd.exe argv (`%VAR%` expansion could break quoting) → prompt via stdin; one shared `shellQuote` (trailing backslashes doubled, `%` refused).
  - Graph tools/Graphify MCP could reveal excluded or secret files → served graph is policy-filtered (`graph.nexus.json`).
  - HTTP token followed the currently active workspace → bound at start.
  - MCP output/errors could carry absolute local paths → removed/redacted.
  - Shared knowledge bodies were not scanned → secrets and local absolute paths block sharing; citations must be indexed files.
  - One malformed teammate record stopped all sharing → per-record validation.
  - Case-sensitive exclusions on Windows → case-insensitive.
- MCP runtime: killing the app's NEXUS MCP server process → app detects it and reconnects with all tools (real-app e2e).
- Agent sessions: CLI session ids are emitted but not persisted or resumed — a retried/recovered task starts a fresh agent session (gap, see priorities).

Still open: live Codex MCP conversation (account limit), PDF text extraction, shared Graphify snapshots, `shared-files` policy, execution-graph UI, task/artifact/patch-review MCP tools, physical two-computer test, code signing.

## STEP 0 — agent harness closed loop (2026-10-26, branch `nexus/step0-harness`)

Implements the STEP 0 gaps from NEXT_PROMPT.md. Commits `7b630be`, `2b41293`, `d03e11a` on `nexus/step0-harness` (worktree `../Nexus-step0`). DB migration v4 adds `tasks.acceptance_criteria/worktree/session_id/attempt/verdict`.

| NEXT_PROMPT gap | Status | Implementation + evidence |
|---|---|---|
| ❌ NO HANDOFF | ✅ fixed | `buildHandoffSection` injects a compact (8 KB-budget) summary of every dependency's result/verdict/diff-files into the dependent task's prompt; injection is audited as a task event. Test: step0 "handoff: the dependent task prompt carries the dependency result". |
| ❌ QA checks the WRONG TREE | ✅ fixed | QA launch inherits the implementation's worktree (`worktree` column, `inheritedWorktree`) and runs inside it. Test: step0 "QA runs inside the implementation worktree". |
| ❌ rejected counts as done | ✅ fixed | `depsMet` requires `done`; `reject()`/`tick()` cascade-cancel all transitive dependents with an explanatory event. `readyTasks` (shared) aligned. Tests: orchestrator "reject() cascades", step0 suite. |
| ❌ no feedback loop | ✅ fixed | QA must end output with a `QaVerdict` JSON block (zod-validated, `extractQaVerdict`; missing block = FAIL). FAIL → automatic fix round: new implementation task with the failure list + repro, reusing the SAME worktree, then fresh QA; bounded by `maxQaIterations` (default 2), then a human-escalation notification. Tests: step0 "QA FAIL spawns a fix round…" and "…escalates to a human". |
| ❌ no task contract | ✅ partial | `acceptanceCriteria[]` on TaskRecord, rendered into the agent prompt (ACCEPTANCE CRITERIA section) and shown in QA/UI. Dependency-result `inputs` are the handoff section; no per-task `outputSchema` beyond the QA verdict. |
| ❌ no orchestrator agent | ✅ implemented | `planFromRequest`: orchestrator-role agent decomposes a request into a DAG JSON (`TaskPlan`, zod-validated, dep indices checked) → created as PENDING tasks for user review; nothing runs until tick/UI "Run queue". Tested with a scripted planner; real-CLI plan runs are opt-in next. |
| ❌ no retries/backoff/timeout/budget/concurrency | ✅ partial | `policies.ts`: per-role wall-clock timeouts, `maxConcurrent` launches (default 2), transient-error retries with exponential backoff (rate limit/429/network patterns, default 2), bounded QA iterations, global stop/resume. NOT implemented: token/cost/step budgets (finished events carry `cost` but nothing enforces a cap). Test: step0 "transient failures retry automatically…", "stopAll cancels running tasks…". |
| ❌ CLI sessions not saved/resumed | ✅ fixed | `started.sessionId` is persisted on the task (column + DB); `retry()` and transient re-dispatch pass `resumeSessionId` to the adapter (`claude --resume`, codex `resume`), with a compact resume checkpoint appended to the prompt. Claude path tested (script adapter echoes the resumed session id). Codex resume remains UNVERIFIED against a live Codex CLI. |
| ❌ no merge flow | ✅ fixed | `mergeCandidates()` (QA PASS → implementation), `merge()` commits the worktree, merges its branch into the main checkout; conflicts abort cleanly and spawn a human-approved `nexus-no-isolate` resolution task. UI "Merge" button on the Task graph. Test: step0 "merge: QA-approved worktree is committed, merged…". |
| ❌ no execution graph UI | ✅ partial | Task graph panel now shows per-task attempt/session/verdict chips, acceptance criteria, dependency counts, merge button, stop-everything/resume/run-queue controls, and a per-task tool-call audit (`→ tool: input` lines from the agent event log). It is a list-with-details, not a drawn graph layout. |

Test evidence (this worktree, macOS): `apps/desktop` orchestrator suites — `orchestrator.test.ts` 2/2, `orchestrator-step0.test.ts` 9/9 (new), `orchestrator-lifecycle.test.ts` 3/3, `orchestrator-recovery.test.ts` 4/4; `packages/shared` 12/12, `packages/luau-analyzer` 47/47, `apps/hub` 39/39; `pnpm -r typecheck` 0 errors. Full desktop `vitest run`: 94 passed / 3 failed / 38 skipped — the 3 failures (`export-demo`, `video` scene detection, `video-nl` hanging-agent deadline) fail identically on unmodified `main` on this machine (electron.exe/ffmpeg environment differences); they are not caused by this change. Skips are the opt-in real-model/GUI e2e groups.

## STEP 4a — structural Studio edits via execute_luau (2026-10-26, branch `nexus/step0-harness`)

Implements the CRITICAL gap: the live Roblox Studio MCP bridge has NO create_instance / set_instance_properties / delete_instance — object creation, property changes and deletion (including UI push from the Generator and game building) never worked in real Studio. Commit `7ca6741`.

| Piece | Status | Evidence |
|---|---|---|
| EditPlan → Luau compiler (`luau-plan.ts`) | ✅ | Strict grammar: dot-identifier paths, PascalCase classNames, identifier property names, whitelisted value constructors (string/number/boolean/nil, Color3, Vector2/3, UDim/UDim2, BrickColor, Enum tokens); injection vectors refused (12 unit tests, incl. bracket paths, `__index`, non-whitelisted objects, NaN). |
| NexusEditId tagging + rollback | ✅ | Every created instance is tagged `NexusEditId = <planId>#<opIndex>`; rollback destroys by attribute (rename-safe) and restores snapshotted property values. Pipeline test: create → verify → rollback leaves no NEXUS instances and untouched user content. |
| Chunked execution | ✅ | 20 ops per `execute_luau` call, `task.wait()` between ops (bridge requirement). Chunking asserted in tests. |
| Apply verification | ✅ | After apply, a generated verify script confirms every created instance exists (parsed from `__NEXUS_VERIFY__` output); missing instances → automatic rollback of the whole plan. |
| Property snapshots | ✅ | `prepareEdit` captures pre-change property values via `inspect_instance` (best-effort; bridges without an inspector degrade to no property restore) and script sources for `set_source` (drift check unchanged). |
| Transport routing | ✅ | `hasNativeStructuralTools()` → legacy direct tools; otherwise `executeLuau` codegen path; `set_source` always rides `multi_edit`, never execute_luau; a bridge with neither path refuses loudly. |
| UI Generator push (STEP 2d dependency) | ✅ core | The uigen plan builder already emitted correct nested paths — the flat-tree failure was the missing create path. Pipeline test reproduces the uigen shape (ScreenGui → Frame → TextButton, UDim2 sizes, escaped strings) and asserts real nesting via inspect + rollback. |

Test evidence: `luau-plan.test.ts` 12/12, `studio-luau.test.ts` 6/6, `studio-mcp.test.ts` 5/5 (legacy native-tool path still green), orchestrator suites 18/18, uigen suite green, desktop typecheck 0 errors. The execute_luau tests run against an in-process server that exposes ONLY the real bridge toolset with a pattern interpreter over an emulated DataModel — it verifies the generated-code contract, not arbitrary Luau. **Live verification on a real place (create → inspect → rollback → verify in an actual Studio) remains opt-in and not yet run on this machine** — run `studio-live-probe` on the Windows box with Roblox Studio open.

Not yet done (carried to next steps): token/cost budgets, drawn execution-graph layout, live-CLI verification of `planFromRequest` and Codex resume, hub `patch`/`review` records consuming the merge flow (STEP 5c). Fresh-checkout install also required a pnpm-workspace.yaml build-approval fix (`allowBuilds` for darwin/better-sqlite3/electron) — pnpm 12 ignores `package.json#pnpm`.
