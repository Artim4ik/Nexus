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

## Knowledge index, NEXUS MCP, Graphify, prompt registry, sharing (branch `feature/knowledge-mcp`, 2026-10-25)

| Suite | Result | Notes |
|---|---|---|
| `knowledge-mcp.test.ts` — index, watcher, restart, real stdio MCP, HTTP auth | **5/5** | secrets/traversal refused, unavailable files not invented, workspace isolation |
| `knowledge-app.e2e.test.ts` — built app: add folder via UI, search, source preview, internal MCP ready, restart, Graphify → Visual Brain combined | **3/3** | 3/3 repeated runs under load after queue fix |
| `mcp-clients.e2e.test.ts` — Claude Code + Codex `mcp add/get/remove` in isolated homes | **2/2** (+1 opt-in) | opt-in: two real Claude Code conversations share knowledge — passed |
| `graphify.test.ts` — real graphifyy 0.9.95 runtime | **6/6** (+1 opt-in) | opt-in: fresh Claude Code answers a dependency question from graph data — passed |
| `knowledge-classes.test.ts` — prompt registry, classes, dedup, stale citations, agent memory, MCP prompts, DOCX | **5/5** | |
| `knowledge-share.e2e.test.ts` — two clients, real embedded-PG Hub | **3/3** | policy-gated; no absolute paths/contents cross; withdraw works |
| `packaged.e2e.test.ts` — `release/win-unpacked/NEXUS.exe` | **2/2** | asar-hosted MCP ready; bundled MCP via node mode |
| Hub suite after adding record types | **39/39** | |

Full desktop run on the branch: 86 passed, 2 failed, 2 skipped. The 2 failures are outside this work: `studio-stdio` (live Studio was in Play mode: "Edit datamodel is not available in Play mode") and `video-nl` "non-JSON agent answer" (already failing on `main` at `96d910b`; touches only `video/nl-edit` + `ScriptAdapter`).

Installer: `apps/desktop/release/NEXUS-Setup-0.1.0-x64.exe` (155 MB, unsigned, default icon) built from this branch.

Bug fixed in shared code: `SyncService.pull()` never removed records deleted on the Hub (snapshot did not prune; cursor skipped the `record.deleted` events). Now prunes from the complete snapshot.

Not implemented / not verified: PDF text extraction (metadata only), local embeddings, shared Graphify snapshots, `shared-files` policy (behaves as shared-knowledge), execution-graph UI, task/artifact/patch-review MCP tools, Phases 8–10 (AI-first modules, AI video editor, Studio/LiveOps graph workflow — active area of the other session), real two-computer manual test (automated two-client only).
