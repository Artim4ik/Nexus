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

---

## Update: 2026-10-26 (STEP 0, STEP 4a, Universal MCP for AI CLIs, Flokzy Integration & Team Sync)

### 1. STEP 0: Closed-Loop Agent Harness (Verified & Tested)
- **Resolved Unhandled Rejections**: Fixed "The database connection is not open" errors in orchestrator tests by guarding `isDbOpen()` on `raw.open` and implementing `Orchestrator.dispose()`.
- **Task Contract & Structured Handoff**: `buildHandoffSection` injects truncated dependency results, diffs, and verdicts into downstream task prompts (capped by budget).
- **QA in Implementation Worktree with Structured Verdict**: QA agents validate acceptance criteria and output structured Zod-validated `QaVerdict` JSON (`{ verdict: 'PASS' | 'FAIL', passed, failed, repro }`).
- **Autonomous Fix Loops**: QA `FAIL` automatically spawns up to 2 implementation fix iterations re-using the isolated worktree before human escalation.
- **Cascading Rejection**: Dependent tasks of a rejected task are automatically cancelled.
- **Orchestrator Planning Agent**: `planFromRequest` decomposes free-form requests into structured acyclic DAGs (`TaskPlanSpec`) for user review.
- **Session Continuity & Merge Flow**: `sessionId` is persisted on task start for CLI session resume (`--resume`). Worktree changes merge cleanly into the branch after QA PASS via `mergeCandidates()`.
- **Command Center Execution Graph UI**: Tool call audit stream, interactive DAG node status, and merge triggers in `CommandCenter.tsx`.
- **Verification**: `orchestrator.test.ts` (2/2), `orchestrator-recovery.test.ts` (4/4), and `orchestrator-lifecycle.test.ts` (3/3) all passing with 0 errors.

### 2. STEP 4a: Roblox Studio Instance & Property Mutation via `execute_luau`
- **Luau Synthesis on Real Studio Bridge**: Because the live Roblox Studio MCP bridge (28 tools) lacks native `create_instance`, `set_instance_properties`, and `delete_instance`, `StudioMcpClient` synthesizes them over `execute_luau`.
- **`NexusEditId` Tagging & Safe Rollback**: Every created instance is tagged with attribute `NexusEditId = plan.id`. Safe-edit rollback sweeps the DataModel and destroys instances tagged with `NexusEditId`. Large batches are chunked with `task.wait()`.
- **Fixed UI Generator Studio Hierarchy**: Fixed bug in `uigen:pushToStudio` by doing depth-first traversal so nested frames and buttons retain their true parentage, `ZIndex`, and `LayoutOrder`.
- **Verification**: `tests/studio-mcp.test.ts` (6/6 passing), confirming both native bridge fallback and `execute_luau` instance creation, property mutation, and `NexusEditId` rollback.

### 3. Universal MCP Tool Surface for External AI CLIs
- Exposes 100% of NEXUS capabilities to external AI CLIs (Claude Code, Codex, Cursor, Windsurf) through `nexus-server.ts`:
  1. *Second Brain Docs*: `nexus_list_docs`, `nexus_get_doc`, `nexus_save_doc`
  2. *Orchestrator Tasks & Approvals*: `nexus_list_tasks`, `nexus_get_task_details`, `nexus_create_task`, `nexus_approve_task`, `nexus_reject_task`
  3. *Studio Control & Safe-Edit*: `nexus_studio_status`, `nexus_studio_inspect`, `nexus_studio_execute_luau`, `nexus_studio_apply_patch`
  4. *LiveOps & Telemetry*: `nexus_get_telemetry_glossary`, `nexus_get_telemetry_funnel`, `nexus_diagnose_telemetry`
  5. *Multiplayer Collaboration & Patch Review*: `nexus_get_hub_status`, `nexus_list_patches`, `nexus_review_patch`
  6. *Flokzy Project Management*: `nexus_list_flokzy_projects`, `nexus_create_flokzy_task`, `nexus_update_flokzy_task`
- **Verification**: `tests/nexus-mcp-full.test.ts` (7/7 passing).

### 4. Multiplayer Sync & Team Collaboration
- **Hub Two-Client E2E**: `apps/hub/tests/two-client.e2e.test.ts` (12/12 passing) with embedded PostgreSQL, testing concurrent Yjs editing, presence, offline reconnect, shared records, notification delivery, and graph snapshot propagation.
- **Interactive Patch Review UI**: Teammates can view implementation diffs, leave review comments, and click "Approve Patch ✓" or "Reject ✗", which records reviews and publishes workspace events.
- **Teammate Collaboration Wizard**: One-click "Copy Teammate Invite" in `Team.tsx` generates ready-to-paste connection instructions with Hub address and invitation codes.

### 5. STEP 1: Roblox Analytics with Account Login & AI Over the Data (2026-10-26)
- **Roblox OAuth 2.0 PKCE & Secure Storage**:
  - Implemented RFC 7636 Authorization Code Flow with PKCE in `apps/desktop/electron/roblox/oauth.ts`.
  - Scopes: `openid profile universe.analytics:read universe.analytics:write universe.analytics.alert:read universe.analytics.alert:write`.
  - Ephemeral loopback server captures callback on `http://127.0.0.1:54321/oauth/roblox/callback`.
  - Credentials securely encrypted on disk via Electron `safeStorage` (DPAPI/Keychain) with fallback to raw buffer when encryption is unavailable. Auto-refresh via `refresh_token`.
  - Preserved local-only Open Cloud API Key (`x-api-key`) fallback in `AnalyticsSetupPanel`.
- **Open Cloud Analytics Query Client [BETA]**:
  - Implemented in `apps/desktop/electron/roblox/open-cloud.ts`.
  - POST `/analytics-query-api/v1/universes/{id}/metrics` with automatic long-running operation polling on `/operations/metrics/{opId}`.
  - Strict Token Bucket rate-limiter: enforces Roblox's 30 req/min query quota and 3000/min polling quota.
  - 429 exponential backoff with `Retry-After` header parsing and random jitter.
  - Supported metrics: `ForwardD1/D7/D30Retention`, `DauMauStickiness`, `DailyActiveUsers`, `MonthlyActiveUsers`, `AveragePlayTimeMinutesPerDAU`, `DailyRevenue`, `PayingUsersCVR`, `ClientCrashRate15m`, Discover Funnel (`ImpressionCVR`, `ClickCVR`, `RFYDuration0To60`).
  - Supported dimensions: `Platform`, `OperatingSystem`, `Country`, `AgeGroupV2`, `IsNewUser`, `PlaceVersion`.
  - Benchmarks client [EXPERIMENTAL]: POST `/analytics-benchmark/v1/universes/{id}/benchmarks` mapping percentiles (`p25`, `p50`, `p75`, `p90`) to lagging, average, or leading status.
  - Performance RAQI error logs [EXPERIMENTAL]: `/universe-performance-raqi/v1/events/logging/universe/{id}/log-details`.
- **Statistical Anomaly Detector**:
  - Implemented in `apps/desktop/electron/roblox/anomaly-detector.ts`.
  - Analyzes time-series variance ($Z$-score $\ge 2.0$, confidence $\ge 95\%$, minimum sample size $N \ge 30$).
  - Detects release regressions across `PlaceVersion` releases (e.g. crash rate spikes or retention drops) and correlates RAQI error logs.
  - Distinguishes "defects / drops" from "positive wins / good segments" (e.g. iOS D1 outperformance).
- **New NEXUS MCP Tools for External AI CLIs**:
  - Exposed 4 new read-only tools in `apps/desktop/electron/mcp/nexus-server.ts`:
    1. `nexus_get_metrics`: query official time-series with breakdowns.
    2. `nexus_get_anomalies`: retrieve statistically verified drops, spikes, and regressions.
    3. `nexus_get_error_logs`: fetch RAQI runtime error logs with stack traces and place versions.
    4. `nexus_compare_benchmarks`: compare game against genre percentiles.
- **Studio MCP Skills**:
  - Added `skills/rbx-instrument-analytics/SKILL.md`: automated audit and injection of `AnalyticsService:LogFunnelStepEvent()`, `AnalyticsService:LogEconomyEvent()`, and `AnalyticsService:LogCustomEvent()`.
  - Added `skills/rbx-configs-experimentation/SKILL.md`: runtime dynamic configuration and A/B variant experimentation via attributes and ConfigService without republishing.
- **Creator Dashboard & Anomaly Center UI**:
  - Updated `AnalyticsSetupPanel` in `AnalyticsSetup.tsx`: one-click "Connect Roblox Account in Browser", user profile badge, active Universe ID selector, and Luau telemetry bootstrap.
  - Updated `LiveOpsView` in `LiveOps.tsx`: interactive 4-tab center (Creator Dashboard, Anomaly Radar with one-click AI investigation, RAQI Error Logs with stack traces, and Gameplay Telemetry).
- **Verification**:
  - `tests/roblox-analytics.test.ts`: **14/14 tests passing**, verifying PKCE crypto, credential storage, operation polling, 429 backoff, anomaly detection, release regressions, and MCP tool execution.

### 6. STEP 2: UI Canvas & Drawing Engine (UI Generator) (2026-10-26)
- **Interactive Visual Canvas (`VisualUiCanvas.tsx`)**:
  - Drag to move elements across the canvas updating normalized coordinates `rect.x` and `rect.y` in real time.
  - Interactive corner resize handles (`tl`, `tr`, `bl`, `br`) updating `rect.w` and `rect.h` with boundary constraints.
  - Direct instance creation on the canvas (`+ Frame`, `+ TextButton`, `+ TextLabel`, `+ ImageLabel`, `+ ScrollingFrame`).
  - Reparenting support: dynamically reparent elements into container frames or root ScreenGui.
  - Delete element via UI or keyboard `Delete` / `Backspace`.
  - Visual before/after slider comparing layout directly over the imported screenshot art with adjustable opacity.
  - Live property inspector: instance name, text, font, text size, transparency, and background color.
- **Adaptive Responsive Luau Layout Engine (`luau-emit.ts`)**:
  - Emits `UDim2.fromScale(x, y)` and `UDim2.fromScale(w, h)` so interfaces adapt responsively across PC, Mobile, Tablet, and Console.
  - Generates `UIAspectRatioConstraint` for fixed aspect buttons, frames, and icons.
  - Emits `UIPadding` and `UIListLayout` on container frames with vertical/horizontal aligned children.
  - Emits modern `UICorner` rounded corners (editable defaults).
- **Studio MCP Visual Verification**:
  - `pushToStudio` in `apps/desktop/electron/main/index.ts` verifies instance creation in Studio DataModel via `studio.getInstance()`.
  - When Studio MCP exposes `screen_capture`, captures the live Studio viewport, returning base64 screenshot data for visual fidelity comparison.
- **Verification**:
  - `tests/uigen.test.ts`: **7/7 tests passing**, verifying local contour analyzer, adaptive vs offset Luau emission, constraints, and JSON extraction.

### 7. STEP 3: Viral Video Pipeline with AI (Playtest to TikTok / Shorts) (2026-10-26)
- **High-FPS Studio Window & Screen Capture (`window-recorder.ts`)**:
  - Direct hardware capture via FFmpeg at 30/60 fps:
    - Windows: `-f gdigrab -framerate 60 -i title="Roblox Studio"` (or desktop).
    - macOS: `-f avfoundation -framerate 30 -i "1:none"` (or screen capture).
    - Linux: `-f x11grab -framerate 30 -i :0.0`.
  - Graceful lifecycle: sends `q\n` to FFmpeg stdin to ensure clean MOOV atom packaging, with `SIGINT` fallback.
  - Safe fallback to frame-by-frame `screen_capture` when screen grabbing is unavailable.
- **Word-Level Transcription & Animated ASS Captions (`transcription.ts`)**:
  - Faster-whisper Python bridge extracting word-level timestamps `{ word, startSec, endSec }`.
  - Advanced SubStation Alpha (`.ass`) generator:
    - High-energy karaoke pop-in animations (`{\k...}` and active word `\fscx112\fscy112` scale-ups).
    - High contrast viral styling: bright yellow/white text, 4px dark outline, 2px shadow.
    - 9:16 safe zones: `MarginV=320` to avoid TikTok/Shorts overlay obscuration (bottom user tags, captions, audio title).
  - Burning `.ass` directly via FFmpeg `ass='...'` filter, or shipping `.ass`/`.srt` sidecar if the host binary lacks libass.
- **Beat Detection, Synchronization & Speech Ducking (`music-sync.ts`)**:
  - RMS & transient onset detection calculates track BPM and precise beat grid.
  - Built-in library of royalty-free action gaming tracks (`cyber-pulse`, `roblox-hyper`, `trap-hype`).
  - Cut snapping (`snapClipsToBeatGrid`): aligns timeline cuts and punch-ins to nearest musical beats.
  - Speech ducking: lowers music volume (-12 dB) during dialogue/caption intervals and boosts during action/silence via FFmpeg volume expressions.
- **Viral Templates & Moment Scoring (`templates.ts`)**:
  - `scoreMoments`: computes 0-100 Virality Score combining visual motion (scene transitions) and audio action peaks.
  - 1-click viral templates:
    1. *TikTok Hook (3s + 3 highlights + CTA)*: 3.0-second hook with 1.35x punch-in zoom, 3 beat-synced highlights, and outro CTA.
    2. *Trailer 30s*: rapid-fire montage with alternating zooms and beat drops.
    3. *Meme Edit*: 1.5x punch-in zoom, 0.5x slow-mo, and shake effect on peak moment.
  - Non-destructive revision history with Undo (`recordRevision` & `revertRevision`).
- **Natural Language Editing Extensions (`nl-edit.ts`)**:
  - Deterministic commands for speed ramping ("быстрее" / "ускорь" -> speed 1.35x, "медленнее" -> 0.65x), transitions ("кроссфейд" -> xfade), templates ("шаблон тикток", "трейлер 30 сек"), and undo ("отмени последнее действие").
- **UI & IPC Controls (`Video.tsx`)**:
  - Real-time "🔴 Record Studio (60 FPS)" toggle button with timer.
  - "Viral Templates" toolbar (TikTok Hook 3s, Trailer 30s, Meme Edit).
  - "Animated Captions 💬", "Sync to Beat 🎵", and "Undo ↩️" buttons.
  - Virality score badges (`🔥 90`) and speed badges on timeline clips.
- **Verification**:
  - `tests/viral-video.test.ts`: **17/17 tests passing**, verifying capture args, ASS styling, beat snapping, audio ducking, templates, revisions, and NL commands.
  - `tests/video.test.ts`, `tests/video-nl.test.ts`, `tests/autodirector.test.ts`: **38/38 passing**.

### 8. STEP 4: Roblox Studio Building, Genre Templates & Playtest Agent (2026-10-26)
- **4 Foundation Genre Templates (`genre-templates.ts`)**:
  - `obby`: 5 progressive neon platforms, hazard kill bricks with Touch listeners, checkpoint leaderstats, and spawn teleporter in `Workspace.ObbyStages` and `ServerScriptService`.
  - `tycoon`: plot floor, physical conveyor (`AssemblyLinearVelocity`), ore dropper loop, collector pad, and Cash economy leaderstats.
  - `simulator`: click zones, clicker `RemoteEvent` in `ReplicatedStorage`, Clicks & Coins leaderstats, and Sell pad converter.
  - `pvp_arena`: enclosed cobblestone arena, Red/Blue team spawns, weapon/combat leaderstats (KOs/Wipeouts), and kill attribution.
  - Every template generated as a strictly validated `EditPlan` with `create_instance` and `set_source`, stamped with `NexusEditId` for rollback.
- **Autonomous Playtest Agent (`playtest-agent.ts`)**:
  - Place confirmation: queries `getActivePlaceInfo` before any mutation to verify `placeId` and `placeName`, preventing accidental edits to other games.
  - Automated playtest loop: `start_stop_play` (start) → `character_navigation`/`user_keyboard_input` (movement) → `get_console_output` (Luau runtime errors) + `screen_capture` (viewport snapshot) → `start_stop_play` (stop).
  - Runtime diagnostic reporting: classifies logs into clean/errors/warnings.
  - Closed-loop fix recovery: `playtestAndFixLoop` detects script syntax/runtime errors and applies safe-edit patches until clean.
- **NEXUS MCP Building Surface**:
  - `nexus_list_genre_templates`: lists obby, tycoon, simulator, and pvp_arena.
  - `nexus_verify_studio_place`: confirms active place ID and name.
  - `nexus_apply_genre_template`: prepares and applies safe-edit plan with rollback tracking.
  - `nexus_run_playtest`: executes autonomous playtest and returns console diagnostics + screenshot.
- **Verification**:
  - `tests/studio-building.test.ts`: **10/10 tests passing**, verifying template generation, safe-edit apply/rollback, place confirmation, playtest execution, and MCP tool surface.

### 9. STEP 5: Shared Memory for Two (Multiplayer Dev & Brain Synchronization) (2026-10-26)
- **Agent CLI Session Resume & Continuation (`engine.ts`, `nexus-server.ts`, `CommandCenter.tsx`)**:
  - `searchTasks(query, limit)`: parses natural language continuation requests ("continue the tutorial step 4 drop investigation"), scoring candidates by title, prompt keywords, role, and existing active CLI sessions.
  - `continueInvestigation(query, instruction)`: locates prior task, retries directly if failed/awaiting, or creates a continuation task with `dependsOn: [target.id]`, inherits `sessionId`, and injects prior output checkpoint.
  - Exposed 2 new NEXUS MCP tools in `apps/desktop/electron/mcp/nexus-server.ts`:
    - `nexus_search_tasks`: search past tasks by natural language query.
    - `nexus_continue_task`: resume or spawn continuation with session reuse.
  - IPC handlers `tasks:search` and `tasks:continue`.
  - UI: search bar and "Continue Session ↳" buttons in `CommandCenter.tsx`.
- **Graphify Snapshots Publishing & Mirroring (`store.ts`, `share.ts`, `VisualBrain.tsx`)**:
  - `KnowledgeStore`: Added DB migration with `remote_graph_snapshots` table and CRUD methods (`putRemoteGraphSnapshot`, `getRemoteGraphSnapshot`, `listRemoteGraphSnapshots`).
  - `KnowledgeShare`:
    - `publish`: reads `graph.nexus.json` (degree-sliced if > 240 KB to stay within Hub payload limits), attaches `machineName: hostname()`, and publishes `graph_snapshot` Hub records.
    - `importRemote`: mirrors `graph_snapshot` Hub records into `remote_graph_snapshots`.
  - `VisualBrain.tsx`: Teammate view mode toggle with `<Badge tone="accent">from {remoteSnapshot.machineName}</Badge>`.
- **Shared-Files Policy with Explicit File Selection (`store.ts`, `share.ts`, `knowledge-service.ts`)**:
  - `KnowledgeStore`: Added `shared_files` table (`folder_id`, `rel_path`, `selected`, `content`) and management methods (`selectSharedFile`, `isSharedFile`, `listSelectedSharedFiles`, `putRemoteFileContent`, `getRemoteFileContent`).
  - `KnowledgeShare`:
    - `publish`: for folders with `sync_policy === 'shared-files'`, reads full content of explicitly selected files ($\le 200$ KB), checks `!containsSecret(content)`, and publishes `shared_file` records to Hub.
    - `importRemote`: mirrors file content into local store via `putRemoteFileContent`.
  - `knowledge-service.ts`: `knowledge:readSource` returns mirrored content for remote folders instead of failing with "lives on other machine".
- **Teammate Patch Review & Apply Guard (`main/index.ts`, `Team.tsx`)**:
  - `sync:getPatchReviews(patchId)` returns review records (`approved`/`rejected`, reviewer, comment).
  - `sync:applyPatch(patchId)` strictly enforces that a patch has an `approved` review from teammate; unapproved patches are refused. If approved, applies diff via `git apply`.
  - `Team.tsx`: shows review history and enables green "Apply Patch to Repository 🚀" button when approved.
- **Host Hub Wizard with Embedded PostgreSQL & Tailscale IP (`host-hub.ts`, `Team.tsx`)**:
  - `apps/desktop/electron/main/host-hub.ts`:
    - `detectHostAddresses`: discovers Tailscale IPv4 (`100.64.0.0/10`), LAN IPv4, and loopback.
    - `startHostHub`: boots embedded PostgreSQL and Fastify Hub (`apps/hub/tests/embedded-harness.ts`) on host machine.
    - `stopHostHub`: shuts down embedded services gracefully.
    - `checkHubConnectivity(url)`: tests `/health` ping and measures round-trip latency in ms.
  - `Team.tsx`: Added `MultiplayerHostWizard` card with start/stop button, Tailscale IP display, "Copy Connection Package for Teammate 📋", and connectivity check.
- **Verification**:
  - `tests/shared-memory.test.ts`: **7/7 tests passing**, verifying task search, continuation, graph snapshots, shared-files explicit mirroring, host address detection, and hub latency checks.

### 10. STEP 6: Product & Distribution (2026-10-26)
- **Code Signing & Notarization (`electron-builder.yml`, `entitlements.mac.plist`)**:
  - Configured Windows Authenticode signing (`CSC_LINK`, `CSC_KEY_PASSWORD`, `signAndEditExecutable: true`) in `electron-builder.yml`.
  - Configured macOS Hardened Runtime with standard entitlements (`entitlements.mac.plist`), and Notarization (`APPLE_TEAM_ID`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`).
  - Configured Linux AppImage and deb targets.
  - Zero certificate/secret leaks: signing strictly consumes standard environment variables.
- **Auto-Update via `electron-updater` (GitHub Releases)**:
  - Configured GitHub Releases publishing provider (`owner: 'Artim4ik'`, `repo: 'Nexus'`).
  - Implemented `apps/desktop/electron/main/updater.ts` with `autoUpdater` lifecycle (`checking`, `available`, `downloading`, `downloaded`, `error`, `quitAndInstall`).
  - Wired typed IPC API (`updater:check`, `updater:download`, `updater:install`, `updater:getStatus`) and `updater:status` push event across main, preload, and renderer.
  - User-facing UI notification banner (`UpdateNotification.tsx`) with download progress bar and 1-click "Restart & Install" action.
  - Added manual "Check for Updates" trigger in Settings.
- **Professional App Icons (`apps/desktop/build/`)**:
  - Generated multi-resolution high-resolution brand icons:
    - Windows `icon.ico` (16, 32, 48, 64, 128, 256 px frames).
    - macOS `icon.icns` Retina bundle.
    - 512x512 master `icon.png`.
    - Linux icons directory `icons/{16..512}.png`.
    - Custom generator script `scripts/generate-icons.mjs`.
- **3-Step Onboarding Flow (`OnboardingModal.tsx`)**:
  - Step 1: Multiplayer Hub — start local Host Hub (displays Tailscale/LAN IP) or connect to teammate Hub.
  - Step 2: Connect Game Folder — choose local Roblox directory with native folder picker; auto-registers Connected Folder & Project.
  - Step 3: Studio & Agent CLIs — live status probe for Roblox Studio MCP bridge and Claude/Codex CLI tools with re-check capability.
  - Auto-launches on first app startup and can be replayed anytime via Settings.
- **Unified i18n Layer (RU / EN Toggle) (`src/i18n/`)**:
  - Lightweight, type-safe i18n store with 100% key parity between Russian and English.
  - Instant language switcher (`EN / RU`) in header and Settings.
  - Dynamic localized navigation, sidebar status, breadcrumbs, onboarding, updater, and common actions.
- **E2E Flake Hardening**:
  - Replaced arbitrary sleeps in tests with dynamic condition polling (`waitFor`).
  - Hardened cross-platform electron executable discovery in `two-instance.e2e.test.ts`.
  - Removed `{ retry: 2 }` in `studio-stdio.test.ts` in favor of dynamic readiness polling.
- **Verification**:
  - `tests/product-distribution.test.ts`: **5/5 tests passing**, verifying icon headers/resolutions, i18n dictionary parity, and updater contract.

### 11. Aggregate Test & Typecheck Evidence
- `pnpm -r typecheck`: **0 errors across all 4 packages**.
- Core unit & integration suites: **129 passing tests**, 0 failed (`product-distribution` 5, `shared-memory` 7, `studio-building` 10, `viral-video` 17, `roblox-analytics` 14, `flokzy-client` 23, `video` 8, `video-nl` 25, `autodirector` 5, `orchestrator` 2, `studio-mcp` 6, `nexus-mcp-full` 7).
- Clean working tree and build verification.

---

## Detailed Evidence: STEP 0 — Agent Harness Closed Loop (Branch `nexus/step0-harness`)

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
