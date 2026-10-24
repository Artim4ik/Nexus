# NEXUS Hub — self-hosted collaboration server

Fastify REST API + Hocuspocus collaborative editing WebSocket over PostgreSQL. Runs on any machine you control; designed for a private tailnet (Tailscale/WireGuard) — **never expose it directly to the public internet**.

## Components

| Port | Service | Purpose |
|---|---|---|
| 8787 (REST) | Fastify | Auth, workspaces, invitations, activity, notifications, comments, telemetry ingest + funnels |
| 8788 (WS) | Hocuspocus | Real-time Yjs document editing (`ws:<workspaceId>:<docId>`) |

## Quick start

```bash
docker compose up -d postgres     # postgres:18-alpine on :5432 (user/pass/db: nexus)
cp .env.example .env              # set JWT_SECRET (openssl rand -base64 48)
pnpm install
pnpm db:generate                  # first run only — writes ./drizzle migration
pnpm db:migrate
pnpm dev                          # tsx watch, auto-migrates on boot
```

Health check: `curl http://127.0.0.1:8787/health` → `{"ok":true}`

## Configuration (env)

| Var | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `postgres://nexus:nexus@localhost:5432/nexus` | |
| `JWT_SECRET` | dev fallback + loud warning | **set for any real deployment** |
| `PORT` / `COLLAB_PORT` | 8787 / 8788 | |
| `HOST` | 127.0.0.1 | bind your tailnet IP for team access |
| `INGEST_RATE_LIMIT_MAX` | 60/min per key | Roblox telemetry ingestion |

## Telemetry ingestion

Roblox game servers authenticate with the workspace **ingest key** (owner-visible in NEXUS → Integrations), not user JWTs:

```
POST /api/telemetry/batch
x-nexus-ingest-key: <43-char key>
{ "schema": 1, "gameId": "...", "events": [ ... ], "clientVersion": "1.0" }
```

Batches are Zod-validated (`packages/shared` → `TelemetryBatch`), rate-limited, and stored per session for funnel analysis (`GET /api/workspaces/:id/telemetry/funnel?funnelId=onboarding`).

## Tests

- Unit (always run): permissions, invite/ingest-key generators, collab JWT verification, doc-name parsing — `pnpm test`.
- Integration (requires PostgreSQL): register/login/workspace/invite/telemetry/funnel flow —
  `HUB_TEST_DATABASE_URL=postgres://nexus:nexus@localhost:5432/nexus_test pnpm test`
  (suite skips visibly when the variable is unset).

## Production notes

- Rate limits: 200 req/min global, 10/min on auth endpoints, 60/min per ingest key.
- Passwords: bcrypt (10 rounds). Tokens: HS256 JWT shared by REST + collab WS.
- Invitations: single-use codes with expiry; owner role can never be granted via code.
- Document persistence: Yjs binary state upserted to `doc_states` on every debounced store.
- Graceful shutdown closes both servers and the pool (SIGINT/SIGTERM).
