# Graphify Integration

Official open-source engine `graphifyy` (PyPI, **Apache-2.0**, pinned **0.9.95** in `electron/graphify/runtime.ts`). Fully local: code graphs come from Graphify's structural (AST) extraction — no LLM, no API key, no Graphify Cloud.

## Runtime

- Managed venv at `userData/graphify-venv` (override with `NEXUS_GRAPHIFY_VENV`). Connected Folders → **Install Graphify** creates it with a system Python 3.10+ (`py -3.12/-3.11/-3.10/-3`) and installs `graphifyy[mcp]==0.9.95`. If no Python is found the UI says so; NEXUS keeps working without Graphify.
- Build: `python -m graphify update <folder> --force` with `GRAPHIFY_OUT=userData/graphs/<folderId>` — outputs (`graph.json`, cache, report) never land in the user's folder (verified by hashing the source tree before/after).
- Incremental: Graphify's own cache in the output dir; NEXUS triggers a rebuild 1.5 s after the index changes, one build at a time through a single queue (manual rebuilds join the same queue). `--force` lets deletions shrink the graph.
- Shutdown kills running Graphify processes.

## Graph health and Luau honesty

Graphify 0.9.95 parses `.luau` with a Lua grammar. On typed Luau it reports "syntax errors … partially extracted" and misses constructs (verified on a fixture: the typed generic `local function clamp<T>(…)`, calls inside typed functions, `require(script.Parent.X)` left unresolved).

NEXUS therefore:
1. keeps Graphify's warnings verbatim,
2. compares Graphify's functions with NEXUS's own symbol pass per Luau file and records **gaps**,
3. marks the graph `partial` (vs `ready` / `error`) and `stale` when the index moved past the build,
4. surfaces gaps and conflicts in Visual Brain and in `nexus_get_dependency_graph` — a symbol absent from the graph is never reported as nonexistent.

Provenance labels: Graphify's `EXTRACTED` / `INFERRED` / `AMBIGUOUS` are passed through unchanged. `NEXUS_VERIFIED` is set only on a native-analyzer `requires` edge that Graphify independently found; native-only edges are `NEXUS_NATIVE`.

## Visual Brain

Project picker + mode: **Native NEXUS graph** (existing Luau analyzer, unchanged) · **Graphify graph** · **Combined** (native file nodes merged with Graphify file nodes by path, Graphify symbols attached, white ring = found by both, dashed = inferred/ambiguous, green = NEXUS_VERIFIED, conflict list). Link a connected folder to the project in Connected Folders to enable the overlays.

## Agents

- `nexus_get_dependency_graph` (NEXUS MCP): focused subgraph, freshness, gaps.
- Graphify's own MCP server (`python -m graphify.serve <graph.json>`, tools `query_graph`, `get_node`, `get_neighbors`, `shortest_path`, `graph_stats`, PR tools) is attached to every agent run when a graph exists. Tools are discovered via MCP, not assumed.
- Role prompts are graph-first but require confirming conclusions with source reads.

## Tests (`tests/graphify.test.ts`, real runtime)

detection · Luau partial + gaps + untouched sources · TS build, incremental add, deletion · combined view provenance/conflicts · NEXUS MCP graph tool · Graphify MCP over stdio · fallback when not installed · (opt-in `NEXUS_E2E_AGENTS=1`) a fresh Claude Code conversation answering a dependency question from graph data and naming the Luau gap. App level: `tests/knowledge-app.e2e.test.ts` builds a graph and opens Visual Brain → Combined.

Not done: shared graph *snapshots* over the Hub (the `graph_snapshot` record type exists on the Hub, NEXUS does not publish graphs yet); Studio-only scripts are not fed to Graphify; optional Graphify Cloud is not implemented.
