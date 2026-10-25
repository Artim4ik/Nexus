# Two-PC Setup Guide

How two developers on separate computers share one NEXUS workspace. Total time: ~20 minutes.

## Architecture

```
┌─────────────── PC A (owner) ───────────────┐
│ NEXUS desktop ─┐                           │
│  claude/codex   │  private agent auth       │
│                 ▼                           │
│            NEXUS Hub  ◄── tailnet ──►  PC B NEXUS desktop
│         (REST 8787 / WS 8788)          (editor, own claude/codex logins)
└────────────────────────────────────────────┘
             ▲
             │ HTTPS telemetry (ingest key)
        Roblox game servers
```

The hub exchanges **workspace content only** — tasks, patches, documents, comments, notifications, analytics. Agent credentials and CLI sessions stay private per machine.

## Step 1 — Host the hub (PC A)

1. Install Docker Desktop **or** any PostgreSQL 15+.
2. `cd apps/hub && docker compose up -d postgres`
3. `cp .env.example .env` and set `JWT_SECRET=$(openssl rand -base64 48)`.
4. For team access over a private network, install **Tailscale** on both PCs and set `HOST` to PC A's tailnet IP (e.g. `100.101.102.103`). Keep `HOST=127.0.0.1` for single-machine use.
5. `pnpm install && pnpm db:generate && pnpm db:migrate && pnpm dev`
6. Verify: `curl http://<HOST>:8787/health` → `{"ok":true}`

## Step 2 — Install NEXUS on PC A

1. Build or download the installer (`pnpm package:win` produces `release/`).
2. Install AI CLIs you use (`npm i -g @anthropic-ai/claude-code`, `npm i -g @openai/codex`) and log in once interactively — NEXUS never handles credentials.
3. NEXUS → **Team Workspace** → set Hub URL `http://<HOST>:8787` → Register.
4. Create a workspace ("Thunder Studios"). You are the **owner**.
5. Copy the invitation code (Invite editor button).

## Step 3 — Install NEXUS on PC B

1. Same installer + agent CLI setup as PC A.
2. **Team Workspace** → same Hub URL → Register (own account).
3. Paste the invitation code → joined as **editor**.
4. Both machines now see: shared activity feed, notifications, comments, telemetry funnels, and each other's agent task results.

## Step 4 — Roblox telemetry (both PCs analyze the same game)

1. Owner: **Integrations** → copy the workspace **ingest key**.
2. Add `roblox/nexus-telemetry` to the game (see its README) with the hub URL + key.
3. Publish; sessions flow to the hub within minutes; **LiveOps** shows the onboarding funnel on both PCs.

## Daily two-person workflow

- **Retention bug**: both see the funnel; one clicks *Run AI debugging* → Research/Implementation/QA tasks appear in both Command Centers with approval gates. Only the approver's machine executes agent processes.
- **Review**: patches arrive as diffs + worktree branches; comment on the task (Team Workspace) to discuss.
- **Studio**: each dev keeps their own Studio MCP connection; Team Create remains the shared-editing authority.
- **Offline**: work continues locally (SQLite); click Refresh after reconnecting.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `hub unreachable` | Hub URL wrong, `HOST` still 127.0.0.1, or firewall blocks 8787/8788 |
| Invitation rejected (410) | Code expired/used — generate a new one |
| Funnel empty | Telemetry key mismatch or game not published with the telemetry package |
| Collab WS connects but no edits | Document name must be `ws:<workspaceId>:<docId>` (NEXUS constructs this automatically) |

## Sharing project knowledge (Connected Folders)

1. Both PCs sign in to the same Hub workspace (above).
2. On PC A: Connected Folders → **Add folder…** → pick the project. It is indexed locally (read-only).
3. Set **Visibility** per folder:
   - *Local only* — nothing leaves PC A (default).
   - *Shared metadata* — project-relative paths, file kinds, sizes, revisions.
   - *Shared extracted knowledge* — plus symbols and knowledge entries that cite only shared folders.
   - *Shared selected files* — currently behaves like extracted knowledge; full files are never uploaded.
4. PC B sees the folder as "shared from <PC A>" within ~30 s (or on the next Hub event). PC B's agents can search the symbols and knowledge; asking for file contents returns "lives on <PC A>" — nothing is invented and nothing is read from PC B's disk.
5. Setting the folder back to *Local only* withdraws it from PC B.

Secrets and excluded files are never indexed, so they can never be shared. Verified with two clients against a real Hub on one machine (`knowledge-share.e2e.test.ts`); a real two-computer run over Tailscale has not been performed yet.
