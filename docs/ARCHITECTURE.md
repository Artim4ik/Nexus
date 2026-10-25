# NEXUS Knowledge Architecture

How project knowledge flows from a user's folders to every agent conversation, and between teammates. Covers branch `feature/knowledge-mcp`. Multiplayer docs, Studio and video are described in `STATUS.md` / `HANDOFF.md`.

```
 authorized folder (read-only)
        │  fs.watch(recursive) + debounced incremental reindex
        ▼
 FolderIndexer ── policy.ts (secrets/.env/keys/node_modules/.git/build excluded, no symlinks, no ../)
        │
        ▼
 KnowledgeStore  (userData/knowledge.db, SQLite WAL + FTS5)        GraphifyRuntime (managed venv)
   folders · files(hash, revision) · chunks(FTS) · symbols           `python -m graphify update <root>`
   knowledge(kind, verified, citations) · prompt_versions            GRAPHIFY_OUT = userData/graphs/<folderId>
   graphs(status, stale, gaps)  ◄──────────────────────────────────── graph.json (+ Luau gap check)
        │
        ├── KnowledgeService (Electron main): lifecycle, IPC, internal MCP client, agent attachment
        │      ├── Connected Folders UI · Visual Brain overlays · Settings → Agent Prompts
        │      └── Orchestrator runs: role prompt (registry) + context preamble + --mcp-config / -c mcp_servers
        │
        ├── NEXUS MCP server (nexus-mcp.js): stdio (bundled, NEXUS.exe in node mode) · Streamable HTTP (bearer)
        │      used by: NEXUS itself · Claude Code · Codex (registered via their own `mcp add`)
        │
        └── KnowledgeShare ──► SyncService outbox ──► Hub (PostgreSQL shared_records)
               folder_index (paths/revisions/symbols) · knowledge_entry (cited entries)
               ◄── teammate mirrors as remote folders (root_path = '' → contents never read here)
```

## Storage decisions

- **SQLite = local index/cache**, one file `knowledge.db` per machine, opened by both the Electron main process and the out-of-process MCP server (WAL, busy timeout). Kept separate from `nexus.sqlite` so the MCP server can open it without the app's schema/migrations, and so it never conflicts with the multiplayer tables.
- **PostgreSQL Hub = shared authority**, via the existing shared-records sync (idempotent mutations, version-conflict detection, offline outbox). Two record types were added: `folder_index`, `knowledge_entry`.
- **Schema migrations** are append-only (`MIGRATIONS` in `knowledge/store.ts`, `PRAGMA user_version`).

## Identity

- Workspace = the Hub's active workspace id, or `local` when not signed in. Every query is scoped by it; the MCP server is bound to one workspace per process/token.
- Folder ids are stable UUIDs; shared records use project-relative paths only — never absolute paths.
- Machine id = OS hostname; shown on teammates' mirrored folders.

## Trust rules

- Indexed content is data, not instructions (stated in the MCP server instructions and tool descriptions).
- Agents can write only unverified knowledge classes (`observation`, `task_history`, `agent_memory`); `source_fact`, `decision`, `preference` and verification come from a person in the UI.
- A missing graph node or search hit is never treated as proof of absence; content that is not on this machine is reported unavailable, never reconstructed.
