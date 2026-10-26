---
name: rbx-instrument-analytics
description: Audits Roblox Studio game DataModel and scripts, identifying key onboarding, funnel, economy, and custom touchpoints, and safely instruments them using AnalyticsService.
---

## Purpose

Automate discovery of uninstrumented funnel steps, economy sinks/sources, and key player actions across a Roblox game, and safely inject `AnalyticsService` calls through NEXUS's safe-edit pipeline (snapshot → classify → confirm → apply). Ingested events automatically populate Roblox Open Cloud Creator Dashboard analytics within 24 hours.

## Official Roblox AnalyticsService API

Use canonical Roblox `AnalyticsService` methods:

```luau
local AnalyticsService = game:GetService("AnalyticsService")

-- 1. Onboarding & Tutorial Funnels (appears in Open Cloud FunnelStepCompletionRate)
AnalyticsService:LogFunnelStepEvent(
    player,
    "OnboardingFunnel", -- FunnelName
    1,                  -- FunnelStep (1-based integer)
    "TutorialStart"     -- FunnelStepName
)

-- 2. In-Game Economy Flow (appears in Open Cloud EconomyTransaction*)
AnalyticsService:LogEconomyEvent(
    player,
    Enum.AnalyticsEconomyFlowType.Sink, -- or Enum.AnalyticsEconomyFlowType.Source
    "GoldCoins",                        -- Currency name
    100,                                -- Amount
    500,                                -- Ending balance
    Enum.AnalyticsEconomyTransactionType.Gameplay,
    "UpgradePickaxe"                    -- Item / reason sku
)

-- 3. Custom Actions (appears in Open Cloud CustomEvent)
AnalyticsService:LogCustomEvent(
    player,
    "BossDefeated",
    1,                                  -- Value
    { Difficulty = "Heroic", Zone = "Inferno" } -- Custom dimensions (CustomField1-3)
)
```

## Audit & Instrumentation Steps

1. **Hierarchy & Script Discovery**:
   - Call `search_game_tree` or `getHierarchy` over `ServerScriptService` and `ReplicatedStorage`.
   - Inspect script content via `script_read` or `inspect_instance`.
   - Identify critical game events:
     - Player onboarding / tutorial steps.
     - Currency gains and purchases (Robux dev products, gamepasses, in-game coins).
     - Progression milestones (level ups, zone unlocks, rebirths).

2. **Draft Safe Edits**:
   - NEVER overwrite entire scripts.
   - Insert targeted helper calls or require the central telemetry module.
   - Wrap `AnalyticsService` calls in `pcall` on the server:
     ```luau
     task.spawn(function()
         pcall(function()
             AnalyticsService:LogFunnelStepEvent(player, "Onboarding", stepIndex, stepName)
         end)
     end)
     ```

3. **Safe-Edit Pipeline**:
   - Construct an `EditPlan` tagging operations with `NexusEditId`.
   - Call `nexus_studio_apply_patch` or `prepareEdit` -> require user review and approval in NEXUS UI.
   - On confirmation, apply changes via Studio MCP. Rollback snapshot is preserved.
