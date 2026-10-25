# NEXUS MCP Server

First-party MCP server over the local knowledge index. Official TypeScript SDK (`@modelcontextprotocol/sdk` 1.32.2, `McpServer.registerTool/registerResource/registerPrompt`; no deprecated APIs). Code: `apps/desktop/electron/mcp/nexus-server.ts`.

## Transports

| Transport | Entry | Auth | Use |
|---|---|---|---|
| stdio | `out/main/nexus-mcp.js`, run by `NEXUS.exe` with `ELECTRON_RUN_AS_NODE=1` | local process, workspace from `NEXUS_WORKSPACE_ID` | NEXUS itself, Claude Code, Codex on this PC |
| Streamable HTTP | started from Connected Folders → NEXUS MCP server → Remote | bearer token (32 random bytes, encrypted at rest with DPAPI via Electron `safeStorage`), constant-time compare | remote clients, e.g. over Tailscale; binds 127.0.0.1 unless you enter another host |

## Tools

| Tool | R/W | Notes |
|---|---|---|
| `nexus_list_folders` | read | connected folders, policy, status |
| `nexus_get_index_status` | read | counts incl. skipped secrets / errors |
| `nexus_get_project_context` | read | compact orientation for a new chat (no contents) |
| `nexus_search_knowledge` | read | FTS over chunks + symbol search + knowledge entries; hits carry folderId/path/line/revision |
| `nexus_read_source` | read | ≤400 lines; re-validates the file against disk first; refuses excluded/secret/traversal; reports deleted or teammate-hosted files as unavailable |
| `nexus_get_dependency_graph` | read | Graphify subgraph (callers/callees/imports) with EXTRACTED/INFERRED/AMBIGUOUS labels, freshness and known Luau gaps |
| `nexus_get_knowledge` | read | full entry + stale-citation flags |
| `nexus_get_agent_memory` | read | memories per role |
| `nexus_index_folder` | write (non-destructive) | reindexes an already-connected folder; cannot connect new folders |
| `nexus_save_knowledge` | write | `observation` / `task_history` only; always unverified; deduplicated |
| `nexus_save_agent_memory` | write | per-role memory; unverified |

Every tool: zod input validation, workspace scoping, structured output (`structuredContent`), MCP tool errors instead of crashes, and a log row (tool name, ok, duration — never arguments).

**Prompts:** `nexus-orchestrator`, `nexus-research`, `nexus-implementation`, `nexus-qa` — the effective registry prompt (core or workspace override), optional `task` argument.
**Resource:** `nexus://workspace/summary`.

## How agents get it automatically

- NEXUS keeps its own MCP client connected (health + tool discovery + reconnect with backoff) — Connected Folders shows the state.
- Each orchestrated run is attached with the CLI's documented mechanism: Claude Code `--mcp-config <file>` + `--allowedTools mcp__nexus`; Codex `-c mcp_servers.nexus.*`. When Graphify graphs exist, Graphify's own MCP server is attached too (`graphify-N`).
- External clients: Connected Folders → **Register NEXUS** runs `claude mcp add --scope user nexus …` / `codex mcp add nexus …`, so the CLIs edit their own config files and unrelated servers are preserved. **Remove** runs their `mcp remove`.

## Verified

- Real stdio subprocess + SDK client: search, read, secret/traversal refusal, unavailable reporting, persistence across conversations, workspace isolation (`tests/knowledge-mcp.test.ts`).
- Streamable HTTP: missing/wrong token rejected, per-token workspace scope (same file).
- Claude Code + Codex registration in isolated config homes, unrelated server preserved, `claude mcp get` health check reports Connected (`tests/mcp-clients.e2e.test.ts`).
- Two independent real Claude Code conversations: one saves knowledge, the other retrieves it (opt-in, `NEXUS_E2E_AGENTS=1`).
- Packaged `NEXUS.exe`: internal client ready from inside `app.asar`; external client runs the bundled server with no Node install (`tests/packaged.e2e.test.ts`).

Not verified: other MCP hosts (Cursor, Claude Desktop app) — they should work with the stdio command shown in the UI, but were not tested.
