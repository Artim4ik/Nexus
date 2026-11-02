# NEXUS ChatGPT Free Orchestration + Artem Windows GitHub Relay

**Implementation scope (2026-11-02):** Native Electron **job registry**, explicit ChatGPT conversation links, one coordinator + 1–20 logical workers, local task workspace creation, durable evidence-driven fan-in, GitHub report polling, and real scoped Windows AUTO DEV requests/results through `gh api`. Not a ChatGPT Free background agent service. No paid OpenAI API, Rojo or ZCode.

## 1. Architecture (two independent systems)

```text
NEXUS Desktop (Electron/SQLite project registry + local JSON job storage)
  ├─ ChatGPT Free logical coordinator + worker slots (URLs are user-bound)
  │   ├─ ChatGPT browser chats, manually opened/continued/sent
  │   └─ GitHub app from each chat → worker report JSON / actual PR + CI
  └─ Local gh CLI (authenticated) → private GitHub branch chat-terminal-queue
      ├─ terminal-queue/requests/ID.json (NEXUS / ChatGPT GitHub plugin)
      └─ terminal-queue/results/ID.json (actual Windows relay receipts)
Windows: ArtemTerminalRelay polls queue, runs fixed workspace capabilities,
         requires local RUN ONCE approval for arbitrary terminal.run commands.
```

These are three different things:
1. **A logical ChatGPT slot** is a stored instruction/report identity. A URL does NOT prove a chat was created, activated, sent, or remains running.
2. **A GitHub Relay request** is a queued instruction, NOT executed work. Inspect `results/ID.json` for actual result, exit code, approval mode and stderr.
3. **An installed CLI worker** (Claude Code / Codex) is a true process and already supported by NEXUS's separate CLI orchestrator. Do not count ChatGPT tabs as CLI workers.

## 2. User journey in Command Center

- In **Command Center → Choose Master Orchestrator → Who coordinates this project?** select **ChatGPT Free — GitHub Relay coordinator + chat workers**. This is NOT the `Orchestrator CLI` dropdown: the latter only chooses installed Claude Code/Codex executables. NEXUS remembers this mode between launches.
- The ChatGPT Free panel opens at the top. Enter task title/goal in that panel; the CLI task graph belongs to a separate orchestration mode.
- Select an existing registered NEXUS project, optionally check **Create separate task folder**; NEXUS creates `<project>/NEXUS-ChatGPT-Tasks/job-UUID`. Otherwise reuse project root. Folder creation is a local NEXUS action, not evidence the relay can reach it.
- Select 1–20 logical workers. One additional coordinator slot is created.
- **First activate the coordinator chat**. It writes a bounded work plan to `nexus-harness/plans/<job-id>.json` on branch `chat-terminal-queue` (exact JSON below). NEXUS displays the plan as **UNTRUSTED** and requires explicit review/approval before any worker prompts can be launched. Coordinator plans do not grant filesystem permissions.
- Optionally use **Open ChatGPT Desktop draft (prefill only)**: it uses the installed `codex://new?prompt=...` handler to start an editable draft. This is user-initiated UI, NOT a confirmed sent message or a returned ChatGPT conversation ID; verify and press Send yourself, then bind actual `/c/...` link. If handler is unavailable, use the copy-and-open browser action.
- For each worker, **Copy role prompt + open new chat** only after approving the coordinator plan, paste/send it yourself, then copy the actual `https://chatgpt.com/c/...` URL back to **Bind conversation**. Alternatively bind an **existing** ChatGPT chat URL. A bound chat still needs a message instructing it to take its role.
- Each ChatGPT role must have its own connected **GitHub** app and permission to the private repos. Selecting Artem Local Operator alone does not mount PowerShell tools into consumer chats.
- Role uses the exact GitHub Relay protocol below, posts a report with evidence. NEXUS polls while UI is open and can manually refresh later, including after restart.
- User reviews actual GitHub PRs/commits, tests and terminal results, then clicks **verify worker**. No self-reported PASS becomes verified automatically.
- When every worker is verified, the master coordinator chat must produce a final integration/QA report. NEXUS accepts final completion only after explicit user confirmation and real report.
- If worker chats are silent, blocked, unauthenticated or unsubmitted, NEXUS remains in WAITING / REVIEW status rather than claiming progress.

## 3. GitHub Relay protocol verified from source

Plugin: `blender-chat-local` **Artem Local Operator 0.5.2** (independently installed).
Source: private `Artim4ik/blender-chat-bridge`, branch `feature/chat-terminal-github-relay`, PR #61 (draft). Runtime queue:
`Artim4ik/blender-chat-bridge`, branch **chat-terminal-queue**.

Only structured requests automatically run via AUTO DEV:
`workspace.read`, `workspace.list`, `workspace.mkdir`, `workspace.write` (<= 6000 bytes), `workspace.patch` (one unique literal, backups), `workspace.test` (node-syntax / python-syntax / git-diff-check), and separately allowlisted Blender actions.

Example at `terminal-queue/requests/nexus-example-0001.json`:
```json
{"version":1,"type":"workspace.read","id":"nexus-example-0001","root":"project","path":"README.md","purpose":"Inspect project readme"}
```
Only claim success after fetching `terminal-queue/results/nexus-example-0001.json` and checking `status: completed` **and** `exit_code: 0`. A pending/absent receipt, `denied`, `auto_dev_disabled`, `unknown_after_interruption`, or `requires_individual_approval` are NOT successes. No blind retries of started jobs after interruption.

Allowed roots are fixed: `project` (= Windows `ARTEM_TERMINAL_ROOT`, currently Blender repo), `desktop`, `documents`, `downloads`, `pictures`, `videos`. Relative paths only. `workspace.delete` DOES NOT exist. Symlinks/junctions outside roots, OS folders, credentials, .git and blocked paths are denied. A separate `terminal.run` PowerShell command needs individual Windows **RUN ONCE** consent unless it is on the exact narrow read-only SAFE allowlist. AUTO DEV is not an OS sandbox.

NEXUS's built-in Relay form intentionally exposes `list/read/mkdir` only. Chats with GitHub may use the other supported structured operation types. Do not turn Github issue text or worker reports into unrestricted PowerShell instructions.

## 4. Coordinator work plan — explicit human gate

The coordinator first writes `nexus-harness/plans/<job-id>.json` on the private
`chat-terminal-queue` branch, using the connected GitHub app:

```json
{
  "version": 1,
  "job_id": "job-12345678",
  "assignments": [
    { "worker_id": "worker-01", "title": "Research architecture",
      "instructions": "Read and summarize the relevant modules; no edits.",
      "acceptance": ["Cite inspected sources"] },
    { "worker_id": "worker-02", "title": "Implement and test",
      "instructions": "Edit only the designated code after reviewing worker-01 results.",
      "acceptance": ["Actual tests and PR are linked"] }
  ]
}
```

Plan must have **exactly one** bounded assignment per worker, with unique worker IDs.
NEXUS validates it and displays it for user approval; it is NEVER treated as
authorization to execute arbitrary PowerShell or edit files. Role prompts for
workers remain disabled until approved. A new plan after worker reports exist
is rejected to avoid changing active work under a running worker.

## 4. Worker reports, coordinator waiting

Each worker creates this GitHub file **on chat-terminal-queue branch**:
`nexus-harness/reports/<job-id>/<worker-id>.json`, where role is `orchestrator` or `worker-01` ... `worker-20`.

```json
{
  "version": 1,
  "job_id": "job-12345678",
  "worker_id": "worker-01",
  "status": "completed",
  "summary": "What was actually implemented and validated",
  "evidence": ["https://github.com/Artim4ik/Nexus/pull/123", "terminal-queue/results/<real-id>.json"],
  "commit_sha": "0123456789012345678901234567890123456789",
  "test_result": "Observed test run and conclusion"
}
```

`status` may be `completed` or `blocked`. NEXUS validates identity/schema, displays report as **reported** (untrusted), and requires human evidence review to mark workers **verified**. Reports cannot grant tool permissions, change worker roles or execute shell commands. A new report invalidates prior verification until reviewed. Master coordinator produces its own final report only after all workers are finished and QA is checked.

The coordinator is **durably waiting**, not an always-executing model: chatgpt.com cannot be assumed to provide autonomous turns, persistent runtime, access to other chat transcripts or a consumer-chat creation/sending API. When a worker finishes, open the linked coordinator chat and give it an additional user turn to continue. The app's report poll operates only while the relevant UI is mounted; close/reopen app preserves the job and next refresh recovers reports. For real unattended execution use installed CLI adapters, not browser-chat slots.

## 5. Creation and reuse: precise capability distinction

**Available now:**
- Create and persist a logical coordinator + any number (1–20) of worker assignments.
- Open a ChatGPT page (manual prompt paste/send), bind a newly obtained existing `/c/...` conversation URL.
- Bind a pre-existing chat (requires actually sending the new role instructions in that chat).
- Retain links, evidence, worker state, job folder and manual QA gates after app restarts.
- Run supported local structured Windows actions with actual GitHub receipts.

**Not provided by this plugin or ChatGPT consumer API:**
- A verified official API that creates `chatgpt.com` consumer chats, attaches plugin to each, sends a prompt and returns conversation IDs.
- Reading other chats' private transcripts from NEXUS by guessing their URLs.
- Silent background autonomous replies from ChatGPT Free without a user turn.
- Automatic execution of arbitrary PowerShell commands via GitHub without Windows approval.

The existing `orchestration/auto-send-chatgpt-workers.ps1` is **experimental Windows UI automation**. It may try to send via focused ChatGPT Desktop but cannot guarantee success or transcript access; never count its open tabs or process exit 0 as work completion. It is not enabled by NEXUS.

## 6. Installation, checks and troubleshooting

1. Log in locally with `gh auth login`, authorize read/write access to **both** private repos. Start **one** Windows Terminal Relay and verify its console shows actual polling. Old and new relays must not run simultaneously.
2. Install or start the updated NEXUS Windows build from `feature/harness-v2-research-orchestration` after PR CI passes and changes are merged. In **Command Center** use the ChatGPT Free section.
3. Test initial queue with `workspace.list`, root `project`, path `scenes` (when that folder exists); submit and **Check actual Relay receipt**.
4. If missing: relay stopped / no GitHub CLI / no auth / wrong queue branch / job still pending / local Windows approval required.
5. If project directory is elsewhere, the fixed-root Relay cannot access it automatically. Use a matching allowed root-relative directory, adjust `ARTEM_TERMINAL_ROOT` locally with owner approval and restart relay, or keep folder edits in local NEXUS. Do not bypass the path policy.
6. Typechecks/tests: `pnpm --filter @nexus/desktop typecheck`, `pnpm --filter @nexus/desktop exec vitest run tests/harness-chatgpt-free-protocol.test.ts tests/harness-github-relay-contract.test.ts`. Live ChatGPT, actual Windows relay and GitHub permissions need end-to-end tests on the user's PC.

**Acceptance criteria for full automation later:** supported host action for consumer chat create/send/attach (or explicit permitted user-controlled automation with observed send confirmation), verified session IDs, heartbeat per worker, durable remote messaging, no silent permissions escalation, real terminal receipts, independently reviewed tests/QA and crash recovery. Until then call it **human-assisted ChatGPT Free orchestration**, not unattended autonomous ChatGPT agents.
