# NexusTelemetry (Luau)

Lightweight telemetry ModuleScript for NEXUS LiveOps. Buffers events, ships
batches to your NEXUS hub, and mirrors everything to the official Roblox
`AnalyticsService`. Never yields from `track()` and never throws into game
code — telemetry failure can never break gameplay.

## Install

**Rojo** — map the folder into `ReplicatedStorage`:

```jsonc
// default.project.json
{
  "name": "my-game",
  "tree": {
    "ReplicatedStorage": {
      "NexusTelemetry": { "$path": "../roblox/nexus-telemetry" }
    }
  }
}
```

**Manual (Studio)** — drag `init.luau` into `ReplicatedStorage` and rename the
instance to `NexusTelemetry` (ModuleScript).

## Usage

Server `Script`:

```lua
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local NexusTelemetry = require(ReplicatedStorage:WaitForChild("NexusTelemetry"))

NexusTelemetry.init({
	gameId = "my-universe-id",
	ingestUrl = "https://hub.myteam.example/api/telemetry/batch",
	ingestKey = "<workspace ingest key from NEXUS Team Workspace>",
	clientVersion = "1.4.2",
})

NexusTelemetry.sessionStart()
NexusTelemetry.track("rebirth", { rebirthCount = 3 })
```

Client `LocalScript` (funnel events):

```lua
local NexusTelemetry = require(game:GetService("ReplicatedStorage"):WaitForChild("NexusTelemetry"))

NexusTelemetry.init({ gameId = "my-universe-id" }) -- analytics-only, no hub shipping
NexusTelemetry.track("tutorial_step", { step = 4 })
```

Wrap your protected entry points:

```lua
local ok, err = pcall(loadSaveData)
if not ok then
	NexusTelemetry.trackError("SaveData", err)
end
```

## Config reference

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `gameId` | string | required | Your universe/game identifier |
| `ingestUrl` | string? | nil | Hub batch endpoint; when empty, events only mirror to Roblox analytics |
| `ingestKey` | string? | nil | Workspace ingest key (`x-nexus-ingest-key` header) |
| `batchSize` | number? | 16 | Flush after N buffered events |
| `flushIntervalSeconds` | number? | 30 | Periodic flush timer |
| `useRobloxAnalytics` | boolean? | true | Mirror events via `AnalyticsService:LogCustomEvent` |
| `clientVersion` | string? | "0" | Sent with every batch |

## Standard events

`session_start`, `tutorial_start`, `tutorial_step`, `tutorial_abandon`,
`tutorial_complete`, `training_start`, `first_throw`, `first_reward`,
`upgrade_interact`, `world_transition`, `rebirth`, `purchase_interact`,
`client_error`, `server_error` — plus any snake_case custom event your game
tracks.

## Hub ingestion

Batches POST to `{hub}/api/telemetry/batch` with the
`x-nexus-ingest-key` header (per-workspace secret; rotate it from NEXUS →
Team Workspace). Batch shape (`schema: 1`) is validated server-side against
`packages/shared/src/telemetry.ts`.

## Limitations

- Roblox servers can only reach **publicly routable HTTPS** endpoints. Your
  hub must be reachable from Roblox — do NOT expose your dev machine directly;
  host the hub on a small server / VPS / Tailscale Funnel as appropriate.
- Studio playtests additionally cannot reach plain-HTTP LAN endpoints.
- `playerId` is a per-session GUID (Roblox terms discourage persisting raw
  user identifiers in third-party telemetry; cohorts key on session).
