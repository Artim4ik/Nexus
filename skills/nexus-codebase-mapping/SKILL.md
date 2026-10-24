---
name: nexus-codebase-mapping
description: Build and read the Visual Brain code graph from a Roblox project — Luau require graph, RemoteEvent/RemoteFunction flows, DataStore access, analytics events — with a string/comment-aware analyzer.
---

## Purpose

Index a Roblox project's Luau sources into a `CodeGraph` (nodes + typed
edges) that powers the Visual Brain view and event→script mapping.

## Trigger conditions

- Adding/indexing a project for graph visualization or retention mapping.
- Analyzer misses a pattern or produces a false positive.
- Extending detection to a new code idiom.

## Required tools

- `packages/luau-analyzer/src` — `analyzeProject(files)` entry,
  `strip.ts` (comment/string masking), `detectors.ts` (all patterns).
- Types: `packages/shared/src/codegraph.ts` (`CodeGraph`, `CodeNode`,
  `CodeEdge`, node/edge kind enums).
- Desktop persistence: `graph_cache` table via `apps/desktop/electron/db`.

## Execution steps

1. Feed `SourceFile[] { filePath, source, instancePath?, kind? }`; kind is
   inferred from `.client.luau` / `.server.luau` suffixes when omitted.
2. The analyzer masks comments and string literals first, then detects:
   requires (absolute `game.*` and relative `script.Parent` chains),
   RemoteEvent/RemoteFunction creates + `fires`/`listens`/`invokes`/
   `handles` (bound locals, dot access, chained `WaitForChild("X"):Fire…`),
   DataStore `reads`/`writes`, analytics `tracks` (`LogCustomEvent`,
   `Telemetry.track`), service usage, UI controllers.
3. Resolve requires against file `instancePath`s; numeric or dynamic
   requires surface as warnings, never guesses.
4. Dedup is by (from, to, kind); node ids are stable (`remote:Name`,
   `datastore:Name`, `event:name`, `file:<path>`).

## Safety limits

- Read-only over sources; the analyzer never writes to the project.
- Uncertainty must become a warning, not an invented edge.

## Verification criteria

- `packages/luau-analyzer` vitest suite green (fixtures cover the mini
  project, comment/string immunity, warning cases, dedup).
- Spot-check new patterns with a fixture + assertion before shipping.

## Expected output

A `CodeGraph` JSON (nodes, edges, warnings, generatedAt) plus per-file line
counts, cached for the Visual Brain React Flow view.
