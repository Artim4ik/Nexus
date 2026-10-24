# NEXUS — Collaborative AI Developer OS

Production-grade Windows desktop application for Roblox development teams: native AI-agent orchestration, a shared second brain, LiveOps retention debugging, screenshot-to-UI generation, a local video factory, and a visual codebase brain — connected through a self-hosted collaboration hub.

## What's inside

| Area | Location | What it does |
|---|---|---|
| Desktop app | `apps/desktop` | Electron + React 19 + TypeScript + Tailwind 4, 11 functional views |
| Collaboration hub | `apps/hub` | Fastify + PostgreSQL (Drizzle) + Hocuspocus Yjs, JWT auth, invites, telemetry ingest |
| Shared protocol | `packages/shared` | Zod schemas + pure logic: funnels, task graphs, edit safety, UI trees, timelines |
| Luau analyzer | `packages/luau-analyzer` | Static analysis: require graph, RemoteEvents, DataStores, analytics events |
| Roblox telemetry | `roblox/nexus-telemetry` | Drop-in Luau package: batched events → hub or AnalyticsService fallback |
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

- **Claude Code** (`claude`) — stream-JSON headless mode, session resume, image input
- **Codex** (`codex exec --json`) — JSONL events, sandboxed read-only/workspace-write

The orchestrator runs three genuine subagent processes (**Research** → **Implementation** → **QA**) with dependency tracking, human approval gates, and per-task git worktrees so concurrent agents never collide. See Integrations → agents after install.

## Safety model (Roblox)

- Studio edits go through a **safe pipeline**: verified snapshot → safety classification → human approval → targeted apply → drift detection → rollback. Whole-DataModel replacement and unsnapshotted script writes are refused in code, not just in the UI.
- Team Create remains the authority for shared Studio editing; NEXUS never syncs game state itself.
- AI-generated changes are never published automatically.
- Private agent credentials never leave your machine; the hub exchanges tasks, patches and comments only.

## Status

See [docs/STATUS.md](docs/STATUS.md) for the accurate, test-evidence-backed implementation status and known limitations.
