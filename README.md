# NEXUS — Collaborative AI Developer OS

Windows desktop application for Roblox development teams: AI-agent orchestration, a shared second brain, LiveOps retention debugging, screenshot-to-UI generation, local video editing, and a visual codebase brain — connected through a self-hosted collaboration hub. Recorded verification results and remaining failures are listed below.

NEXUS is an experimental source release. Review the known limitations in [Status](#status) before choosing an integration. Contributions and reproducible bug reports are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## What's inside

| Area | Location | What it does |
|---|---|---|
| Desktop app | `apps/desktop` | Electron + React 19 + TypeScript + Tailwind 4; 11 views, local SQLite |
| Agents / orchestrator | `apps/desktop/electron/{agents,orchestrator}` | Claude Code/Codex CLI adapters, dependency/approval gates, git worktrees, retry and recovery; recovery assertions pass but leave unhandled SQLite errors |
| Multiplayer sync | `apps/desktop/electron/sync` | Outbox/cache, shared task records, version conflicts, event replay, Electron main `ws` fallback and reconciliation pull |
| Collaboration hub | `apps/hub` | Fastify + PostgreSQL (Drizzle) + Hocuspocus Yjs; auth, invites, telemetry, shared records, patch review data and agent-event notifications |
| Second Brain | `apps/desktop/src/views/SecondBrain.tsx` | Tiptap collaborative editing, presence, offline cache, markdown/wikilinks; two-instance GUI E2E covers workspace join, text/presence and a shared record |
| LiveOps / integrations | `apps/desktop/electron/main` | Local telemetry/funnels/glossary and focused investigation prompts; skills/prompts manager with read-only hook summaries |
| Studio MCP | `apps/desktop/electron/mcp` | Default stdio bridge, live tool discovery/hierarchy reads, custom HTTP transport; safe-edit pipeline tested against an in-process server |
| Video Studio | `apps/desktop/electron/video` | FFmpeg probe/scenes/export, SRT captions, RU/EN deterministic edits and agent timeline edits; live NL vertical-format assertion currently fails |
| UI Generator | `apps/desktop/electron/uigen` | Screenshot analysis, schema-validated editable trees, vision-agent path and Luau emission |
| Shared protocol | `packages/shared` | Zod schemas + pure logic: funnels, task graphs, edit safety, UI trees, timelines |
| Luau analyzer | `packages/luau-analyzer` | Static analysis: require graph, RemoteEvents, DataStores, analytics events |
| Roblox telemetry | `roblox/nexus-telemetry` | Event validation, client/server batching and retry, AnalyticsService mirror/fallback, AutoInstrument deep-action hooks |
| Skills | `skills/` | 9 project-local SKILL.md agent playbooks |

## Quick start (single machine)

```bash
# prerequisites: Node 22+, pnpm 12 (npm i -g pnpm), Git, FFmpeg (optional but recommended)
pnpm install

# desktop app (dev mode with HMR)
pnpm dev

# run all tests (shared, analyzer, desktop engines, hub)
pnpm test
```

## Collaboration hub (two machines)

```bash
cd apps/hub
docker compose up -d postgres      # or any PostgreSQL 15+
cp .env.example .env               # set a strong JWT_SECRET
pnpm db:generate && pnpm db:migrate
pnpm dev                           # REST :8787, collab WS :8788
```

Then in NEXUS → **Team Workspace**, point both machines at the hub (`http://<host>:8787`), register, create a workspace and invite your teammate with a code. Full walkthrough: [docs/TWO-PC-GUIDE.md](docs/TWO-PC-GUIDE.md).

## AI agents

NEXUS connects to coding agents already installed and authenticated on your machine through their **official headless CLIs** — no provider API keys, ever:

- **Claude Code** (`claude`) — stream-JSON headless mode, prompt sent over stdin, session resume
- **Codex** (`codex exec --json`) — JSONL events, read-only/workspace-write modes, image arguments; prompt remains a command argument and stdin is closed

The orchestrator routes **Research** → **Implementation** → **QA** with dependency tracking, human approval gates and per-task git worktrees. Recovery tests verify separate OS processes using fixture agents; those tests do not demonstrate live model reasoning. See Integrations → agents after install.

## Safety model (Roblox)

- Studio edits use a **safe pipeline**: snapshot → safety classification → confirmation where required → drift detection → targeted apply/rollback. Pipeline tests use an in-process MCP server; live stdio tests cover discovery, reads and tool resolution, not all live write/rollback operations.
- Team Create remains the authority for shared Studio editing; NEXUS never syncs game state itself.
- AI-generated changes are never published automatically.
- CLI authentication stays with the installed CLI. The hub carries shared records, task summaries, patches, documents, telemetry and workspace events; task synchronization omits explicit local-path and raw-log fields.

## Status

The following results are an **archived verification run from 2026-10-25**. They do not establish the status of the current commit. Check the [GitHub Actions runs](https://github.com/Artim4ik/Nexus/actions) for the revision you intend to use:

| Check | Result |
|---|---|
| Desktop Vitest | **70 passed, 1 failed**, plus **18 unhandled errors**, exit 1 |
| Shared Vitest | **12 passed**, exit 0 |
| Luau analyzer Vitest | **47 passed**, exit 0 |
| Hub Vitest | **39 passed**, exit 0 on rerun |
| Roblox telemetry (Lune) | **43 checks passed**: events 21, client 7, server 15 |
| Desktop `tsc --noEmit -p tsconfig.json` | exit 0, no diagnostics |

The complete run is **not green**: live video-NL leaves the export format as `landscape` instead of `tiktok`, and recovery emits SQLite rejections after database closure. A verbose desktop rerun again reports 70 passed / 1 failed, with 17 unhandled errors. It confirms two-instance GUI **3/3**, recovery **4/4 assertions** and live Studio stdio **3/3**; passing recovery assertions do not clear the unhandled errors. Hub's separate sync integration block still requires `HUB_TEST_DATABASE_URL` and is not covered by the ordinary run.

See [docs/STATUS.md](docs/STATUS.md) for feature boundaries and [the verification report](docs/verification/2026-10-25/README.md) for every command, exit code and captured output. Builds, installer smoke and two physical PCs were not checked in this run.

## License

Project-owned source code is available under the [MIT License](LICENSE). Third-party dependencies and components retain their own licenses and copyright notices; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

