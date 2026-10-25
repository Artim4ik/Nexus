# NEXUS → 10/10: prompt for the next agent

Refined one step at a time against the actual code (`main`, 2026-10-25). Statuses: ✅ exists and tested · ⚠️ partial · ❌ missing.

```
You are the lead engineer of NEXUS (github.com/Artim4ik/Nexus, main branch; Electron desktop + Hub (Fastify/PostgreSQL) + NEXUS MCP).
Product: two friends build Roblox games with shared AI memory, draw UI, make viral AI videos and steer their game's analytics through AI.
Currently ~5.5/10. Bring it to 10/10. Order: STEP 0 (harness) → 4a (creating instances via execute_luau) → 1 → 2 → 3 → 4 → 5 → 6.

HARD RULES
- Roblox Studio ONLY through Roblox Studio MCP + the existing safe-edit pipeline (snapshot → classify → confirm → apply → rollback).
  NO Rojo, no file sync, no project.json. Studio/Team Create is the source of truth. Never overwrite a whole game.
- Target the right Studio instance (list_roblox_studios → instance with a place; confirm before edits in someone else's place).
- Check git status and parallel agents first, work in a separate worktree, commit in logical pieces, don't weaken tests,
  don't mock real integrations, don't claim work without proof. Update docs/STATUS.md after every step.

ALREADY EXISTS (reuse it, don't rewrite): Connected Folders + NEXUS MCP (stdio/HTTP, 11 tools, 4 prompts), Graphify + Visual Brain,
Agent Prompt Registry, Orchestrator→Research→Implementation→QA with crash recovery, Hub (workspaces, invites, Yjs Second Brain,
shared records, shared knowledge), Studio MCP (live reads verified), UI generator (screenshot→Luau), video (FFmpeg, scenes,
NL edits, autodirector), Luau telemetry + funnels, NSIS installer. Docs: docs/STATUS.md, HANDOFF.md, MCP.md, GRAPHIFY.md.

STEP 1 — Roblox analytics with account login and AI over the data
Exists: ✅ own telemetry (roblox/nexus-telemetry: Luau client/server, Lune 43/43), ✅ ingest to the Hub by workspace key,
✅ AnalyticsSetup panel generates the Luau bootstrap, ✅ local funnels / LiveOps with an event glossary and AI diagnosis.
⚠️ the Open Cloud API key field in AnalyticsSetup only stores the key — nothing in the code uses it.
❌ no Roblox account login, ❌ no data from the official analytics, ❌ no automatic search for good/bad segments and alerts.
CHECKED against the official docs (create.roblox.com/docs/cloud, 2026-10-25): Open Cloud returns almost the whole Creator Dashboard.
 - Auth: OAuth 2.0 (authorize https://apis.roblox.com/oauth/v1/authorize, token .../oauth/v1/token) or an API key
   (x-api-key). Scopes: universe.analytics:read, universe.analytics:write, universe.analytics.alert:read/write.
 - Analytics Query API [BETA]: POST /analytics-query-api/v1/universes/{id}/metrics (time series; breakdown, filter,
   granularity) → long-running operation → GET .../operations/metrics/{opId}; dimension values via /dimension-values.
   Limit 30 req/min per key/authorization (429 → exponential backoff), operation polling 3000/min.
 - Metrics (examples): ForwardD1/D7/D30Retention, DailyCohortRetention, DauMauStickiness, DailyActiveUsers,
   MonthlyActiveUsers, AveragePlayTimeMinutesPerDAU, AverageSessionLengthMinutes, Visits, TotalSessionsEndedInBucket,
   DailyRevenue, AverageRevenuePerPayingUser, PayingUsersCVR, ItemMonetizationRevenue, Discover funnel (ImpressionCVR,
   ClickCVR, EndToEndCVR, QualifiedEndToEndCVR, RFYDuration0To60 = bounce in the first minute), performance (ClientCrashRate15m,
   ClientFps*, ClientMemory*, ServerFrameRate*, ServerCrashCount, PeakConcurrentPlayers — 28 days), economy
   (EconomyTransaction*), funnels (FunnelStepChurnRate, FunnelStepCompletionRate, by FunnelName/FunnelStep),
   custom events (CustomEvent*), thumbnails (Thumbnail*), DataStore/MemoryStore usage, abuse reports.
   Dimensions: Platform, OperatingSystem, Country, Locale, AgeGroupV2, IsNewUser, AcquisitionSource, PayerStatus,
   PlaceVersion, CustomField1-3 and others (they differ per metric — check the table in docs/cloud/guides/analytics/metrics).
 - Benchmarks [EXPERIMENTAL]: POST /analytics-benchmark/v1/universes/{id}/benchmarks — percentiles against other games.
 - Alerts [EXPERIMENTAL]: CRUD of alerts on a metric + incidents (/analytics-alert-control-plane/...), webhookReceiverConfig.
 - Error logs [EXPERIMENTAL]: /universe-performance-raqi/v1/events/logging/universe/{id}/log-details.
Conclusion: official data is the primary source; own telemetry is for gameplay events, and funnels/economy/custom
are better sent through AnalyticsService (then they arrive in Open Cloud with dimensions). Mark BETA/EXPERIMENTAL in the UI.
Do:
 a) Roblox OAuth 2.0 (PKCE, local redirect, scopes above) → token+refresh in safeStorage → choose an experience (universeId).
    Fallback: an API key (the existing AnalyticsSetup field — wire it up, don't remove it).
 b) Analytics client: query → operation polling → cache in SQLite/Hub (shared by both friends), backoff on 429,
    a request quota (30/min) via a queue. Dashboard: retention, DAU/MAU, playtime, revenue/ARPPU/CVR, Discover funnel,
    performance, funnels, custom events; breakdowns by platform/new/payers/PlaceVersion.
 c) Instrumentation via the Studio MCP skill rbx-instrument-analytics: the AI audits the game and adds Funnel/Economy/Custom
    events via AnalyticsService (through safe-edit, after confirmation) → in a day the data is in Open Cloud.
 d) Anomaly detector: change vs baseline and vs benchmarks, per segment and per PlaceVersion (release regressions!),
    sample size and confidence; correlation ≠ defect. Good segments (what works) are shown too.
 e) Agents get access through new NEXUS MCP tools: nexus_get_metrics, nexus_get_anomalies, nexus_get_error_logs,
    nexus_compare_benchmarks (read-only), so the Research agent can link a drop → events → code (Graphify) → error logs.
 f) Measures: proposed patch/ConfigService value (skill rbx-configs-experimentation — A/B and live values without a restart),
    applied ONLY after approval; Roblox alerts are created via the API by the user's decision, webhook → Hub → both friends.
 Acceptance: real OAuth login with your own account, real experience metrics in the dashboard (with dimensions),
 an anomaly report with numbers, and an AI investigation citing metrics + code files + error logs.

STEP 0 — agent harness (do it first: steps 1–5 are built on it)
Checked (engine.ts, agents/*, 2026-10-25). Exists: ✅ durable tasks in SQLite (status, events, agent output = checkpoint),
✅ crash recovery (running → failed with a reason, retry), ✅ cancel kills the process tree, ✅ approval gates, ✅ worktree
for implementation, ✅ dependencies (DAG validation), ✅ real Claude/Codex CLIs with stdin prompts, ✅ NEXUS/Graphify MCP is
attached to every run, ✅ prompt registry, ✅ verified by real three-agent and recovery e2e tests.
❌ NO HANDOFF: a task's prompt is fixed at creation; QA does not receive the research findings or the implementation diff.
❌ QA checks the WRONG TREE: QA's cwd = the main repo, while the implementation changes live in the worktree.
❌ rejected counts as "done" for dependencies → QA starts after a REJECTED implementation.
❌ no feedback loop: the QA verdict (PASS/FAIL) is not parsed, FAIL does not return the work to implementation.
❌ no orchestrator agent: plans come from code templates (createInvestigationTasks), there is no LLM decomposition of an
   arbitrary request into a task DAG with acceptance criteria.
❌ no automatic retries/backoff, a fixed 20-minute timeout, no token/cost/step budget, no concurrency limit.
❌ CLI sessions (sessionId) are not saved/resumed; no context compaction on long runs.
❌ no merge of the worktree back after a QA PASS + approval (mergeWorktree exists, no UI/flow).
❌ no execution-graph UI (task → subagents → tool calls → checkpoints → artifacts).
Do:
 a) Task contract: {goal, acceptanceCriteria[], inputs (links to artifacts of dependencies), outputSchema}. When launching
    a dependent task, inject a compact summary of the dependency results + diff/artifacts (with a size limit).
 b) QA runs in the implementation worktree (or gets the diff + a checked-out tree), returns structured JSON
    {verdict, passed[], failed[], repro[]} (validate with zod). FAIL → automatically a new implementation iteration with
    the failure list (max N iterations), then escalation to a human.
 c) Rejected ≠ satisfied: dependents of a rejected task move to blocked/cancelled.
 d) Orchestrator agent: request → plan (DAG JSON, validated by validateTaskGraph) → shown to the user → run.
 e) Policies: retries with backoff for transient errors (rate limit, network), per-role timeouts, budget
    (tokens/minutes/steps) with a stop, a concurrency limit, a global "stop everything".
 f) Persist sessionId and resume (claude --resume / codex exec resume) + compaction (summary of the event log).
 g) After QA PASS + approval: merge the worktree into the branch (via the patch-review from step 4e), conflicts → a task to the agent.
 h) Execution graph UI and an audit of tool calls (from stream-json events) per task.
 Acceptance: one request "fix the drop at tutorial step 4" → the orchestrator builds a plan → research → implementation
 (worktree) → QA in the same worktree with a FAIL → automatic re-implementation → PASS → approval → merge; all
 artifacts and handoffs are visible in the graph; an app restart in the middle resumes the session.

STEP 2 — UI: draw it entirely yourself
Exists: ✅ screenshot import, ✅ local analyzer (blocks/palette) and Codex vision → UiElementTree (strict schema),
✅ preview, ✅ Luau generation (Copy button), ✅ uigen:pushToStudio through safe-edit (create_instance).
❌ BUG: pushToStudio parents EVERY element to the single parentPath — tree nesting is lost (frames inside
   frames come out flat). Fix it: create depth-first, parent = the already created parent element, keep
   ZIndex/LayoutOrder; one safe-edit plan with a single confirmation and a single rollback.
❌ no drawing canvas, ❌ no style/property editing after analysis, ❌ no verification of the result in Studio,
❌ no adaptivity (Scale/UIAspectRatioConstraint/UIListLayout instead of pixels).
Do:
 a) A canvas in the UI Generator: Frame/TextLabel/TextButton/ImageLabel/ScrollingFrame primitives, drag, resize,
    nesting (drag into a parent), colors/corner radius/stroke/font, layers. Plus a "sketch by hand" mode → vision turns
    the sketch into a tree. The canvas and the screenshot produce the same UiElementTree.
 b) A properties panel and an "AI, make it look like ..." text command that edits the tree (strict schema validation).
 c) Emit adaptive UI: Scale positions, UIAspectRatioConstraint, UIListLayout/UIPadding where the layout repeats,
    TextScaled with UITextSizeConstraint; preview at 3 sizes (phone/tablet/PC).
 d) (depends on STEP 4a: the real bridge has no create_instance — creation goes through execute_luau.)
    Insert into Studio ONLY through MCP (safe-edit, nested), into StarterGui of the chosen place, then Studio MCP
    screen_capture (or a hierarchy read via inspect_instance) → compare with the original → the AI fixes
    discrepancies, at most N iterations; show the before/after diff.
 Acceptance: draw a menu with 3 buttons inside a nested frame → in real Studio the same hierarchy appears
 (verified by an MCP read), the screenshot matches, rollback removes everything that was created.

STEP 3 — viral videos with AI
Exists: ✅ FFmpeg pipeline (probe, scene detection, export 9:16/16:9, zoom crop), ✅ NL edits (deterministic RU/EN parser
+ Claude agent, JSON-dialect hardening, the format intent is applied), ✅ Video Studio UI (import → scenes → highlights →
NL edit → agent → export, GUI e2e), ✅ autodirector (electron/video/autodirector.ts): "film in the game and edit" through Studio MCP
start_stop_play + screen_capture → mp4 from frames → edit (tests use a fake Studio).
⚠️ capture through screen_capture = separate JPEGs (~170 KB each) → a slideshow at a few fps, not 30–60 fps; live
   auto-capture was NOT run. ⚠️ captions only from an imported .srt (faster-whisper only has an availability probe).
❌ no music / beat sync, ❌ no transitions (plain concat), ❌ no animated captions, ❌ no TikTok/Shorts templates,
❌ no "virality" scoring of highlights (only scene changes / loudness).
Do:
 a) Real capture: control the playtest via MCP (start_stop_play, character_navigation/user_keyboard_input for movement
    and scripted shots), and record frames with ffmpeg window capture of the Studio window (gdigrab by title) at 30/60 fps.
    Keep screen_capture as a fallback. Live-verify on a real place: a playable MP4 ≥ 30 fps (ffprobe).
 b) Transcription: managed faster-whisper (like the Graphify venv) → word-level timings → animated captions
    (ASS karaoke/pop-in, emoji, safe zones for 9:16), burn-in or a sidecar.
 c) Music: a local library of tracks with a license note, beat detection (onset/BPM via ffmpeg/aubio-like code),
    cuts and zooms on the beat, ducking under speech.
 d) Transitions/effects: xfade, punch-in zoom, shake, speed ramp, freeze frame + text — as timeline operations,
    with an NL command for each.
 e) Templates: "TikTok hook 3s + 3 highlights + CTA", "update trailer 30s", "meme edit"; AI picks a template from the request.
 f) Moment scoring: motion/loudness + vision (frame → "how interesting/funny" via an agent) → rank highlights.
 g) Original files are never modified; every revision is a new timeline version, with "undo" and A/B comparison.
 Acceptance: "make a 30-second TikTok from this playtest with captions and music on the beat" → playable 1080×1920
 MP4 ≥ 30 fps with burned-in captions and music; "make it faster" → a new version, the previous one preserved.
Video engine (choice, checked 2026-10-25):
 - Base: keep FFmpeg for capture, cuts and final encoding; for motion graphics/captions/transitions use Remotion
   (React → MP4; there is a Claude plugin "Remotion" with skills for captions/audio/render; mind the Remotion license
   for teams — free for individuals and small companies, check the terms).
 - Ready-made Claude plugins to use as a reference or inside the pipeline: "IT Reelsmaker" (local: word-level captions,
   virtual camera, loudness, 1080×1920 via Remotion), "Motion Reel" (beat grid, synthesized music/SFX, contact-sheet critique,
   no API keys). Remote services (ManyMotions etc.) only optionally, with a clear account warning.
 - Do NOT reverse-engineer Adobe or any other closed apps (licenses/ToS, legal risk). If export to a "pro"
   editor is needed — through official paths: OpenTimelineIO (.otio/.xml) → Premiere Pro / DaVinci Resolve,
   Premiere UXP/ExtendScript scripts and the DaVinci Resolve Python API are official and allowed.
Note: SPINOFF.md (from the previous agent) is stale — its "first actions" are already done (commit 6aace4a);
take its useful details about the Studio bridge, but rely on docs/STATUS.md.

STEP 4 — building games in Studio through MCP
Exists: ✅ Studio MCP client over stdio (%LOCALAPPDATA%\Roblox\mcp.bat), live reads verified (list_roblox_studios,
get_studio_state, search_game_tree, inspect_instance, script_read), studio_id is injected, the instance with an open place
is chosen; ✅ safe-edit (snapshot → classify → confirm → apply → drift check → rollback), live only for script edits
(multi_edit).
❌ CRITICAL: the real Studio MCP (28 tools, checked 2026-10-25) has NO create_instance / set_instance_properties /
   delete_instance. In studio-client.ts TOOL_CANDIDATES createInstance falls back to insert_asset (inserting a store asset
   by ID — wrong semantics), setProperty/deleteInstance have no real tool. So creating/changing/deleting objects
   (including UI from step 2) does NOT work in real Studio.
What the bridge really has: execute_luau (Edit/Client/Server), multi_edit, script_read/grep/search, search_game_tree,
inspect_instance, start_stop_play, get_console_output, screen_capture, character_navigation, user_keyboard_input,
user_mouse_input, generate_procedural_model / generate_mesh / generate_material / generate_texture, search_asset,
insert_asset, upload_image, store_image, skill (rbx-instrument-analytics, rbx-device-simulator-lua,
rbx-configs-experimentation, rbx-unit-test, rbx-debug, rbx-perf-profiling, rbx-scene-analysis, rbx-process-receipt-misuse).
Do:
 a) Re-implement create/setProperty/delete in safe-edit on top of execute_luau: generate Luau from a VALIDATED
    EditPlan (no free-form code from the agent), mark created instances with an attribute NexusEditId, snapshot
    properties BEFORE the change (inspect_instance), rollback = Luau that deletes instances with that NexusEditId and
    restores properties. Chunk large batches with task.wait() (as the tool description requires). Map insert_asset only
    to an explicit "insert asset by ID" operation. Live test on a COPY or a separate test place: create → verify via
    inspect → rollback → verify.
 b) Genre templates (obby, tycoon, simulator, PvP arena) as a sequence of safe-edit plans: Folder structure, scripts via
    multi_edit, models via generate_procedural_model / search_asset+insert_asset (cross-owner — only with confirmation).
 c) Playtest by the agent: start_stop_play → character_navigation/user_keyboard_input → get_console_output (errors) +
    screen_capture → stop → a report to the QA agent. Fix through safe-edit, repeat until clean.
 d) Use the Studio skills as agent tools: rbx-instrument-analytics (ties into step 1: the AI inserts AnalyticsService
    events itself), rbx-device-simulator-lua (UI check from step 2 on devices), rbx-configs-experimentation (A/B and live
    values without a restart — for the "measures" from step 1), rbx-unit-test.
 e) Patch review for the friend: every plan/diff goes into a Hub `patch`/`review` record, a review UI with approve/reject,
    apply only after approve.
 f) Studio confirmation: before changes, show the place name/placeId; never write into a place other than the chosen one.
 Acceptance: in a test place, "make a simple obby with 5 platforms and a finish" → the instances really appear (MCP read),
 the playtest shows no errors in the console, rollback restores the place to its original state.

STEP 5 — shared memory for two
Exists: ✅ Hub (workspaces, invites by code, roles), ✅ shared records with an offline outbox and version conflicts,
✅ Yjs Second Brain with presence, ✅ shared knowledge by folder policy (local/metadata/knowledge), ✅ two-instance GUI e2e,
✅ Team shows patches and their diff.
❌ agent CLI sessions are NOT saved (the adapters emit a sessionId, nothing stores it) → retry/recovery start from
   scratch, "continue yesterday's investigation" only works through knowledge entries; ❌ Graphify graphs are not shared
   (the Hub has a graph_snapshot type, but nobody publishes it); ❌ no approve/reject for patches in Team;
❌ Tailscale is only a hint in an input field, no wizard; ❌ the `shared-files` policy behaves like shared-knowledge;
❌ no real test on two PCs.
Do:
 a) Store the sessionId in the task (DB + events), resume via `claude --resume` / `codex exec resume`; when resuming,
    pass a compact summary of the checkpoint (events + result) to the agent. Search through past tasks:
    "continue the X investigation" finds the task and resumes it.
 b) Publish Graphify snapshots (filtered graph.nexus.json, ≤256 KB or split into chunks) as graph_snapshot,
    the friend sees the graph in Visual Brain marked "from <machine>".
 c) Patch review: approve/reject/comment in Team, apply only after approve, notifications to both.
 d) Hub-on-two wizard: start the Hub on one PC (embedded PostgreSQL is already used in tests), show the Tailscale IP,
    a connection code for the friend, a connectivity check.
 e) shared-files: explicit per-file selection, full file content in a record (within the limit) only for selected files.
 f) Manual acceptance on two real PCs following docs/TWO-PC-GUIDE.md; record the results in STATUS.md.

STEP 6 — product
Exists: ✅ NSIS installer (silent install/uninstall tested), ✅ packaged e2e (MCP from asar, Graphify detection, persistence),
✅ typecheck 0 errors, ✅ Hub/shared/analyzer/Lune suites green.
❌ no code signing, ❌ no auto-update (electron-updater is not used), ❌ default icon, ❌ no onboarding,
❌ UI mixes RU and EN, ⚠️ desktop e2e flakes under load in a full run (Integrations agent discovery, live Studio read,
   intermittently two-instance launch) — passes in isolation.
Do: signing (certificate from the user, not in the repo), electron-updater with GitHub Releases (github.com/Artim4ik/Nexus),
icon, 3-step onboarding (Hub → folder → Studio/agents), a single i18n layer RU/EN, fix the e2e flakes properly
(not with retries): wait for readiness instead of sleeps, process isolation, separate ports/profiles.
```
