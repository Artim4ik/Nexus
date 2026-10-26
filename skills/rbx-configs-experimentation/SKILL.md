---
name: rbx-configs-experimentation
description: Implements runtime dynamic configuration and A/B experimentation in Roblox games without server restarts or game republishing.
---

## Purpose

Enables developers to adjust gameplay variables, drop rates, tutorial friction, and test A/B variant configurations live in running Roblox servers using attributes, ConfigService patterns, or Hub-synced parameters.

## Architecture

1. **Central Dynamic Config Folder**:
   Store live-tunable attributes in `ReplicatedStorage.NexusConfigs` (or a `Configuration` instance).
   - Server scripts read runtime attributes using `:GetAttribute("ConfigKey")`.
   - Attribute change events `:GetAttributeChangedSignal("ConfigKey"):Connect(...)` apply instant tuning (e.g. XP multiplier, boss health, pricing).

2. **A/B Variant Assignment**:
   Hash player `UserId` into persistent deterministic variant buckets:
   ```luau
   local function getVariant(player: Player, experimentName: string): string
       local hash = (player.UserId + #experimentName * 31) % 100
       if hash < 50 then
           return "VariantA"
       else
           return "VariantB"
       end
   end
   ```
   Tag custom dimensions in `AnalyticsService:LogCustomEvent` with `CustomField1 = variant` so retention and revenue differences appear separated in Open Cloud Creator Dashboard.

3. **Safe Modification via Studio MCP**:
   - Studio MCP sets attributes on runtime configuration instances via `execute_luau`:
     ```luau
     workspace:SetAttribute("TutorialSkipEnabled", true)
     ```
   - Modifications are recorded as an `EditPlan` in NEXUS, requiring approval before execution.
