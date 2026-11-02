# NEXUS Setup

## Prerequisites

| Tool | Version | Required for | Check |
|---|---|---|---|
| Node.js | ≥ 22 | everything | `node --version` |
| pnpm | ≥ 12 | build/test | `npm i -g pnpm` |
| Git | any | worktrees, patches | `git --version` |
| FFmpeg + ffprobe | any recent | Video Studio | `ffmpeg -version` |
| PostgreSQL 15+ (or Docker) | — | collaboration hub only | `docker compose up -d postgres` |
| Claude Code / Codex CLI | — | AI subagents (optional but core value) | `claude --version`, `codex --version` |
| Python + faster-whisper | — | optional local transcription | `pip install faster-whisper` |
| Roblox Studio + MCP enabled | — | Studio integration | Studio → Preferences → MCP Server |

## Build & run

```bash
pnpm install          # installs all workspaces, rebuilds native deps for Electron
pnpm dev              # desktop app, dev mode (HMR)
pnpm test             # 92 tests across all packages
pnpm build            # production build of every workspace
pnpm package:win      # Windows NSIS installer → apps/desktop/release/
```

FFmpeg note: NEXUS auto-detects the best available ffmpeg build on the machine
(PATH first, then known app-bundled locations) and adapts: hardware vs libx264
encoders, burned captions vs `.srt` sidecar when the build lacks libass. Override
anytime with the `NEXUS_FFMPEG`/`NEXUS_FFPROBE` env vars or Settings → tooling.

## Desktop update channel (private repo)

The GitHub repository is private. CI produces unsigned Windows installers under GitHub Actions;
it does **not** publish a public GitHub Release. Electron's default GitHub update provider
cannot access `/releases.atom` anonymously and returns HTTP 404, so this development build
**does not check that private feed automatically**.

To enable update checks in a deployment where a real accessible GitHub Releases channel and
`latest.yml` are already configured, explicitly set `NEXUS_ENABLE_RELEASE_UPDATES=1`
in the installed app's environment. Do not bundle a GitHub PAT or session cookie in the
installer. Until a proper signed release/update channel is configured, download a verified
Windows build from the repository's Actions artifacts and reinstall manually.

## First run inside NEXUS

1. **Projects** → add your Roblox source folder → *Index* (Visual Brain graph).
2. **Integrations** → verify agents show `installed`; connect Studio MCP.
3. **Team Workspace** → hub login (or skip for solo use — everything except sharing works offline).
4. **Command Center** → dispatch your first subagent task.

## Where data lives

| Data | Location |
|---|---|
| Local DB (projects, tasks, snapshots, docs) | `%APPDATA%/nexus-desktop/nexus.sqlite` |
| Hub DB | PostgreSQL `nexus` database |
| Agent worktrees | `<project>/.nexus/worktrees/<taskId>` |
| Packaged installer | `apps/desktop/release/` |
