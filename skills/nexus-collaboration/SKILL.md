---
name: nexus-collaboration
description: Set up and operate the self-hosted NEXUS hub (Fastify + PostgreSQL + Hocuspocus) for two-machine shared workspaces: accounts, invitations, roles, real-time documents, and team notifications.
---

## Purpose

Run the self-hosted collaboration layer: JWT auth, owner/editor/viewer
workspaces, invitation codes, activity feed, notifications, comments, and
Yjs document sync over Hocuspocus.

## Trigger conditions

- Onboarding a second developer / second PC onto a shared workspace.
- Hub startup, migration, or connection problems.
- Adding shared state (activity, comments, notifications) for a feature.

## Required tools

- `apps/hub/src` — `app.ts` (REST), `collab/index.ts` (Hocuspocus +
  `doc_states` persistence), `auth.ts`, `db/schema.ts` (Drizzle/Postgres).
- `apps/hub/docker-compose.yml` (Postgres) and `.env.example`.
- Generated migrations in `apps/hub/drizzle` (`pnpm --filter @nexus/hub
  db:generate` / `db:migrate`).

## Execution steps

1. `docker compose up -d postgres`, copy `.env.example` → `.env`, set a real
   `JWT_SECRET`, then `pnpm dev` (REST :8787, collab WS :8788).
2. Two-PC setup: each user installs NEXUS, points Settings → Hub at the hub
   URL, registers, owner creates a workspace + invitation, teammate accepts.
3. Documents open as `ws:{workspaceId}:{docId}` Yjs docs; presence and
   cursors come from Hocuspocus; offline edits replay on reconnect.
4. Emit team notifications via `POST /api/workspaces/:id/notifications`
   (validated `NotificationKind`); poll `/api/notifications` client-side.
5. Telemetry uses the workspace **ingest key** header, never user JWTs.

## Safety limits

- Never commit `.env`; never log JWTs or ingest keys.
- Bind to `127.0.0.1` locally; expose only over Tailscale/VPN — the hub is
   not hardened for the public internet.
- Telemetry ingest is rate-limited per key; do not raise limits casually.

## Verification criteria

- `apps/hub` vitest suite green; with `HUB_TEST_DATABASE_URL` set, the
  gated integration suite runs the full register → invite → accept →
  telemetry → funnel flow.

## Expected output

A running hub, two connected clients sharing one workspace, and green tests.
