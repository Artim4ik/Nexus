# NEXUS Harness V2 — Research, Architecture and Delivery Plan
Last researched: 2026-11-02. Target: existing private Artim4ik/Nexus monorepo. Status: implementation branch; NOT a completed 10/10 application.

## 0. Key decision: improve existing NEXUS, don't duplicate it

Existing foundations verified from repository:
- apps/desktop: Electron 45 + React 19 + TypeScript + local SQLite, CommandCenter UI.
- apps/desktop/electron/orchestrator: real CLI agents, plan DAG, approvals, retry/recovery, worktrees and independent QA.
- apps/hub: Fastify + PostgreSQL + Hocuspocus team collaboration.
- packages/shared: validated task schemas.
- MCP: Roblox Studio native integration and knowledge. Do NOT introduce Rojo or ZCode.
- Existing issues: planner previously suggests only 2–5 tasks; DAG validation happened while persisting individual tasks, risking a partially created plan if a late dependency is bad; UI required a separate Run click after Plan.

Do not rewrite the existing desktop stack just to use a new framework. Integrate proven components incrementally behind tests and feature flags.

## 1. Product contract

User enters a goal, selects project/workspace, sets available providers and permission policy. NEXUS then:
1. Discovers workspace and tool capabilities.
2. Defines measurable acceptance criteria.
3. Plans a dependency DAG with dynamically many logical workers and independent branches.
4. Dispatches each worker to an actual available agent CLI/API session with isolated context.
5. Streams progress, logs, decisions, screenshots, test results and artifacts.
6. Conducts independent QA, reworks failed portions, and merges validated changes.
7. Persists checkpoints and resumes after restart.
8. Outputs an actual deliverable, provenance, and a confidence/evidence report.

Quality goal is assessed against objective tests and user-visible results, not assigned by a subjective LLM score alone.

## 2. Multi-agent runtime

Topology: user goal -> Orchestrator -> graph planner -> READY queue -> worker scheduler -> provider adapters -> tool gateways/worktrees -> independent QA -> integration gate -> delivery.

Worker record: id, parent goal, role, task brief, acceptance criteria, provider, model, session ID, dependencies, resource locks, tool permissions, status, attempts, checkpoint, artifacts, measured spend and verdict.

Provider adapters:
- Phase 1: reuse authenticated CLI providers already present in NEXUS (Claude Code, Codex) as actual OS processes. No unrequested API key, paid billing or Web UI scraping.
- Phase 2: optional official model APIs/SDK when user connects them; model-provider quotas remain enforceable.
- Phase 3: A2A remote agents and MCP tool catalogs behind capability negotiation.
- A ChatGPT consumer conversation is NOT a documented programmable child-agent primitive. Opening many ChatGPT UI tabs is not a substitute for a supported agent runtime.

Parallelism:
- No hard-coded limit on total logical tasks or graph depth.
- Actual in-flight executions require capacity-aware limits, queue fairness, provider quota handling and file/desktop resource locks.
- Fan out independent research; serialize edits of overlapping files and a single Blender/Roblox Studio live scene.
- Use provider model routing by task difficulty and cost. Escalate only when benchmark evidence shows that it helps.

## 3. Reliability

- SQLite durable event log + worker/task snapshots (existing), upgraded to transactional graph creation.
- Idempotency keys for external actions and job dispatch; dedupe after restart.
- Persist provider session ID and code/worktree paths. A crash reclaims or quarantines a running task; it never blindly repeats side effects.
- Retry only transient failures, with exponential backoff + jitter, rate-limit compliance and circuit breakers.
- Resource locks per project/file group/application target, lease expiration, bounded concurrent job pool.
- Future option: Temporal for durable multiday workflows when SQLite-based local orchestration no longer meets SLOs.
- Explicit pause / resume / cancel and graceful shutdown; emergency stop visible in desktop UI.

## 4. Context and memory

- Each subagent has isolated conversation/session state.
- Handoff capsule includes task goal, verified facts, source references, relevant diffs and tests; never dump full transcripts.
- Existing KnowledgeStore FTS5 + symbol graph and verified/unverified distinction should be reused.
- Prioritize fresh source retrieval, context compaction, selective summarization and citation-based facts.

## 5. Tools and local integrations

- MCP as tool protocol: scoped capabilities, authenticated transports, untrusted tool results.
- A2A for independent inter-agent service discovery and task/artifact exchange.
- Native Roblox Studio MCP, Blender MCP, GitHub integration, Windows scoped workspace executor.
- Browser/UI automation via Playwright or a supported computer-use integration when genuinely available; capture screenshots for verification.
- External messages, privileged system changes, credential handling, purchases and destructive actions remain distinct consent gates.

## 6. QA/evaluations

A 100-point readiness rubric (not an automatic LLM score):
- 20: core functionality and real artifact delivery;
- 15: reproducible tests and isolated QA;
- 15: crash recovery / idempotency / cancellations;
- 15: security / scoped permissions / secret handling;
- 10: multi-agent scaling and contention management;
- 10: traceability / cost / usage visibility;
- 10: UX / accessibility / responsiveness;
- 5: installation / packaging / update / documentation.

P0 acceptance tests:
- 200 independent logical workers can be represented and planned, independent of physical concurrency.
- Fanout/fanin waves have correct dependencies and stable order.
- Invalid final dependency rejects the full plan before any DB writes.
- User can Plan & Run from CommandCenter, or disable automatic start.
- Each actual agent run emits a durable result and QA verdict; integration never trusts unverified PASS.

P1 acceptance tests:
- Crash/restart after partial work, no duplicate side effects.
- 2 providers in parallel with resource lock conflict tests.
- File conflicts trigger review; no unsafe auto-merge.
- User can see complete causal trace: task -> tool call -> artifact -> test -> verdict.

P2 acceptance tests:
- Real screenshot/reference comparison for Blender.
- Real Roblox Studio edit/rollback via native MCP.
- Offline recovery, quota exhaustion, multi-device sync and multi-project workloads.
- Independent user journey tests on installed Windows application.

## 7. Delivery milestones

M0 — Discover baseline and establish benchmark: inspect existing suite, run typechecks/tests, catalog actually-connected CLI providers and MCP tools.

M1 — Planner V2 (this branch): adaptive task DAG prompt, zero partial-creation for invalid plans, no fixed number of logical worker tasks, wave computation, QA criteria, default-on Plan & Run toggle.

M2 — Scheduler V2: adjustable provider-aware concurrency and weighted fair queue; per-resource locks, idle cleanup and worktree collision detection; live UI metrics.

M3 — Memory + reliability: transactional graph write, trace spans, automatic resumable checkpoints, crash tests, idempotent recovery, cost/usage instrumentation.

M4 — Skills, tools and plugin marketplace: per-worker capability authorization, versioned skills, MCP discovery, native Blender/Studio tasks and evidence store.

M5 — Quality harness: independent Critic/Test Writer/QA, replayable eval datasets, side-by-side screenshots and task-specific quality rubrics.

M6 — Productization: installer/auto-update, first-run onboarding, Windows start, search history, detailed analytics dashboard, documentation and backup/restore.

M7 — Scalability: distributed workers through A2A, durable distributed workflows (evaluate Temporal), rate-limit-aware scheduler and multi-user collaboration.

All milestones require passing existing tests and do not remove Roblox/Video/SecondBrain/Knowledge Hub functionality.

## 8. Research and external references

1. OpenAI Agents SDK overview: https://developers.openai.com/api/docs/guides/agents/sdk
2. OpenAI orchestration/handoffs: https://developers.openai.com/api/docs/guides/agents/orchestration
3. OpenAI integrations/tracing: https://developers.openai.com/api/docs/guides/agents/integrations-observability
4. OpenAI tool/guardrail docs: https://openai.github.io/openai-agents-js/guides/guardrails/
5. Anthropic Claude Agent SDK/subagents: https://claude.com/resources/articles/building-agents-with-the-claude-agent-sdk
6. Anthropic managed multiagent orchestration: https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration
7. Microsoft Agent Framework (stable since Apr 2026): https://devblogs.microsoft.com/agent-framework/microsoft-agent-framework-version-1-0/
8. Microsoft orchestration patterns: https://learn.microsoft.com/agent-framework/workflows/orchestrations/
9. LangGraph persistence/checkpoints: https://langchain-ai.github.io/langgraphjs/how-tos/cross-thread-persistence-functional/
10. Temporal durable execution: https://docs.temporal.io/workflows
11. Temporal orchestration/retry patterns: https://docs.temporal.io/design-patterns
12. MCP authorization (2025-11-25): https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/authorization.mdx
13. A2A 1.0 specification: https://a2a-protocol.org/latest/specification/agent-card/
14. A2A roadmap (Sep 2026): https://a2a-protocol.org/latest/roadmap/
15. OpenTelemetry generative AI semantic conventions: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-spans.md
16. OpenAI computer use guidance: https://developers.openai.com/api/docs/guides/tools-computer-use
17. OpenAI computer integration recipes: https://developers.openai.com/api/docs/guides/tools-computer-use-integration
18. OWASP LLM Excessive Agency: https://owasp.org/www-project-top-10-for-large-language-model-applications/assets/PDF/OWASP-Top-10-for-LLMs-v2025.pdf

## 9. Known constraints

- This feature branch is source-only until actually run on Windows in a full NEXUS installation.
- No tool here was found that can create/manage unlimited independent consumer ChatGPT chats programmatically. The app uses genuine provider agent processes.
- No guarantee of infinite quotas, cost-free models or unlimited wall-clock runtime; expose actual provider and system resource constraints.
- A high-quality final result requires real end-to-end testing, not just a completed roadmap.
