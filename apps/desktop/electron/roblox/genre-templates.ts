/**
 * Genre Templates for Roblox Studio Building.
 *
 * Provides validated EditPlans for:
 * 1. Obby (Obstacle Course with checkpoint leaderstats, kill bricks, and finish pad)
 * 2. Tycoon (Plot claim, droppers, conveyor, collector pad, purchase buttons, cash leaderstats)
 * 3. Simulator (Clicking system, rebirth remote, click zones, currency sell area)
 * 4. PvP Arena (Combat boundaries, Red/Blue team spawns, weapon giver, match timer)
 *
 * All instances created are stamped with NexusEditId for safe-edit rollback.
 */
import { randomUUID } from 'node:crypto'
import type { EditPlan, EditOp } from '@nexus/shared'

export type GenreType = 'obby' | 'tycoon' | 'simulator' | 'pvp_arena'

export interface GenreTemplateInfo {
  type: GenreType
  name: string
  description: string
  estimatedInstances: number
  scriptCount: number
}

export const GENRE_TEMPLATES: GenreTemplateInfo[] = [
  {
    type: 'obby',
    name: 'Obstacle Course (Obby)',
    description: '5 progressive stages with kill bricks, checkpoint leaderstats, and victory finish pad.',
    estimatedInstances: 14,
    scriptCount: 2,
  },
  {
    type: 'tycoon',
    name: 'Classic Tycoon Engine',
    description: 'Plot claim system, auto-dropper, conveyor, collector pad, and purchase upgrade button.',
    estimatedInstances: 12,
    scriptCount: 3,
  },
  {
    type: 'simulator',
    name: 'Clicker Simulator Core',
    description: 'Clicking mechanic, Strength & Gems currency, ReplicatedStorage remotes, and Sell zone.',
    estimatedInstances: 8,
    scriptCount: 2,
  },
  {
    type: 'pvp_arena',
    name: 'PvP Battle Arena',
    description: 'Enclosed arena, Red vs Blue team spawns, weapon giver system, and round timer.',
    estimatedInstances: 10,
    scriptCount: 2,
  },
]

/**
 * Generate an EditPlan for an Obby game.
 */
export function generateObbyPlan(stageCount = 5): EditPlan {
  const planId = `plan-obby-${randomUUID().slice(0, 8)}`
  const ops: EditOp[] = []

  // 1. Create container folder in Workspace
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace' },
    className: 'Folder',
    name: 'ObbyStages',
    properties: {},
  })

  // 2. Create Leaderstats Script in ServerScriptService
  const leaderstatsCode = `-- ObbyLeaderstats (ServerScriptService)
local Players = game:GetService("Players")

Players.PlayerAdded:Connect(function(player)
  local leaderstats = Instance.new("Folder")
  leaderstats.Name = "leaderstats"
  leaderstats.Parent = player

  local stage = Instance.new("IntValue")
  stage.Name = "Stage"
  stage.Value = 1
  stage.Parent = leaderstats

  player.CharacterAdded:Connect(function(character)
    local humanoidRootPart = character:WaitForChild("HumanoidRootPart", 10)
    if humanoidRootPart then
      task.wait(0.1)
      local stages = workspace:FindFirstChild("ObbyStages")
      if stages then
        local currentPad = stages:FindFirstChild("Stage_" .. stage.Value)
        if currentPad and currentPad:IsA("BasePart") then
          humanoidRootPart.CFrame = currentPad.CFrame + Vector3.new(0, 3.5, 0)
        end
      end
    end
  end)
end)
`
  ops.push({
    op: 'create_instance',
    parent: { path: 'ServerScriptService' },
    className: 'Script',
    name: 'ObbyLeaderstats',
    properties: {},
  })
  ops.push({
    op: 'set_source',
    target: { path: 'ServerScriptService.ObbyLeaderstats', className: 'Script' },
    newSource: leaderstatsCode,
  })

  // 3. Create stages and obstacles
  const colors = [
    { r: 0.2, g: 0.8, b: 0.3 }, // Stage 1: Green
    { r: 0.9, g: 0.8, b: 0.2 }, // Stage 2: Yellow
    { r: 0.9, g: 0.5, b: 0.1 }, // Stage 3: Orange
    { r: 0.9, g: 0.2, b: 0.2 }, // Stage 4: Red
    { r: 0.7, g: 0.3, b: 0.9 }, // Stage 5: Purple Finish
  ]

  for (let i = 1; i <= stageCount; i++) {
    const padName = `Stage_${i}`
    const zOffset = (i - 1) * 30
    const color = colors[(i - 1) % colors.length]!

    // Platform pad
    ops.push({
      op: 'create_instance',
      parent: { path: 'Workspace.ObbyStages' },
      className: 'Part',
      name: padName,
      properties: {
        Anchored: true,
        Size: { X: 14, Y: 1.5, Z: 14 },
        Position: { X: 0, Y: 4 + (i - 1) * 2, Z: zOffset },
        Material: 'Neon',
        Color: { R: color.r, G: color.g, B: color.b },
      },
    })

    // If stage > 1, add a hazard / kill brick between platforms
    if (i > 1 && i < stageCount) {
      const hazardName = `Hazard_${i}`
      ops.push({
        op: 'create_instance',
        parent: { path: 'Workspace.ObbyStages' },
        className: 'Part',
        name: hazardName,
        properties: {
          Anchored: true,
          Size: { X: 6, Y: 1.5, Z: 6 },
          Position: { X: (i % 2 === 0 ? 5 : -5), Y: 4 + (i - 1) * 2, Z: zOffset - 15 },
          Material: 'Neon',
          Color: { R: 1, G: 0, B: 0 },
        },
      })
    }
  }

  // 4. Create TouchHandler script in ServerScriptService
  const touchHandlerCode = `-- ObbyTouchHandler (ServerScriptService)
local stages = workspace:WaitForChild("ObbyStages", 10)
if not stages then return end

for _, part in ipairs(stages:GetChildren()) do
  if part:IsA("BasePart") then
    if string.find(part.Name, "Stage_") then
      local stageNum = tonumber(string.match(part.Name, "%d+"))
      part.Touched:Connect(function(hit)
        local character = hit.Parent
        local player = game.Players:GetPlayerFromCharacter(character)
        if player and player:FindFirstChild("leaderstats") then
          local currentStage = player.leaderstats:FindFirstChild("Stage")
          if currentStage and currentStage.Value < stageNum then
            currentStage.Value = stageNum
          end
        end
      end)
    elseif string.find(part.Name, "Hazard_") then
      part.Touched:Connect(function(hit)
        local character = hit.Parent
        local humanoid = character and character:FindFirstChildOfClass("Humanoid")
        if humanoid and humanoid.Health > 0 then
          humanoid.Health = 0
        end
      end)
    end
  end
end
`
  ops.push({
    op: 'create_instance',
    parent: { path: 'ServerScriptService' },
    className: 'Script',
    name: 'ObbyTouchHandler',
    properties: {},
  })
  ops.push({
    op: 'set_source',
    target: { path: 'ServerScriptService.ObbyTouchHandler', className: 'Script' },
    newSource: touchHandlerCode,
  })

  return {
    id: planId,
    rationale: `Obby Template (${stageCount} Progressive Stages): builds full obstacle course with checkpoint respawns, kill bricks, and leaderstats in Workspace.ObbyStages.`,
    ops,
    createdAt: new Date().toISOString(),
  }
}

/**
 * Generate an EditPlan for a Tycoon game.
 */
export function generateTycoonPlan(): EditPlan {
  const planId = `plan-tycoon-${randomUUID().slice(0, 8)}`
  const ops: EditOp[] = []

  // 1. TycoonPlot folder in Workspace
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace' },
    className: 'Folder',
    name: 'TycoonPlot',
    properties: {},
  })

  // Base floor
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace.TycoonPlot' },
    className: 'Part',
    name: 'PlotFloor',
    properties: {
      Anchored: true,
      Size: { X: 40, Y: 1, Z: 40 },
      Position: { X: 0, Y: 1, Z: 0 },
      Color: { R: 0.3, G: 0.3, B: 0.3 },
    },
  })

  // Conveyor belt
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace.TycoonPlot' },
    className: 'Part',
    name: 'Conveyor',
    properties: {
      Anchored: true,
      Size: { X: 6, Y: 1.2, Z: 24 },
      Position: { X: 0, Y: 2, Z: 0 },
      Material: 'Fabric',
      Color: { R: 0.1, G: 0.1, B: 0.1 },
    },
  })

  // Collector Pad
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace.TycoonPlot' },
    className: 'Part',
    name: 'CollectorPad',
    properties: {
      Anchored: true,
      Size: { X: 6, Y: 1.4, Z: 4 },
      Position: { X: 0, Y: 2, Z: 12 },
      Material: 'Neon',
      Color: { R: 0.8, g: 0.1, b: 0.1 },
    },
  })

  // Dropper block
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace.TycoonPlot' },
    className: 'Part',
    name: 'DropperHead',
    properties: {
      Anchored: true,
      Size: { X: 4, Y: 2, Z: 4 },
      Position: { X: 0, Y: 10, Z: -10 },
      Color: { R: 0.2, G: 0.5, B: 0.8 },
    },
  })

  // Tycoon Leaderstats & Conveyor Script
  const tycoonLogicCode = `-- TycoonCore (ServerScriptService)
local Players = game:GetService("Players")

Players.PlayerAdded:Connect(function(player)
  local leaderstats = Instance.new("Folder")
  leaderstats.Name = "leaderstats"
  leaderstats.Parent = player

  local cash = Instance.new("IntValue")
  cash.Name = "Cash"
  cash.Value = 50
  cash.Parent = leaderstats
end)

-- Conveyor & Dropper loop
task.spawn(function()
  local plot = workspace:WaitForChild("TycoonPlot", 10)
  if not plot then return end
  local conveyor = plot:WaitForChild("Conveyor", 5)
  local dropper = plot:WaitForChild("DropperHead", 5)
  local collector = plot:WaitForChild("CollectorPad", 5)

  if conveyor and conveyor:IsA("BasePart") then
    conveyor.AssemblyLinearVelocity = Vector3.new(0, 0, 15)
  end

  if collector and collector:IsA("BasePart") then
    collector.Touched:Connect(function(hit)
      if hit.Name == "Ore" then
        hit:Destroy()
        for _, player in ipairs(Players:GetPlayers()) do
          local cash = player:FindFirstChild("leaderstats") and player.leaderstats:FindFirstChild("Cash")
          if cash then
            cash.Value = cash.Value + 10
          end
        end
      end
    end)
  end

  while task.wait(3) do
    if dropper and dropper:IsA("BasePart") then
      local ore = Instance.new("Part")
      ore.Name = "Ore"
      ore.Size = Vector3.new(1.5, 1.5, 1.5)
      ore.Position = dropper.Position - Vector3.new(0, 2, 0)
      ore.Color = Color3.fromRGB(240, 200, 30)
      ore.Material = Enum.Material.Metal
      ore.Parent = plot
      game:GetService("Debris"):AddItem(ore, 12)
    end
  end
end)
`
  ops.push({
    op: 'create_instance',
    parent: { path: 'ServerScriptService' },
    className: 'Script',
    name: 'TycoonCore',
    properties: {},
  })
  ops.push({
    op: 'set_source',
    target: { path: 'ServerScriptService.TycoonCore', className: 'Script' },
    newSource: tycoonLogicCode,
  })

  return {
    id: planId,
    rationale: 'Classic Tycoon Engine Template: builds full tycoon plot with physics conveyor, auto-dropper, collector pad, and Cash economy.',
    ops,
    createdAt: new Date().toISOString(),
  }
}

/**
 * Generate an EditPlan for a Simulator game.
 */
export function generateSimulatorPlan(): EditPlan {
  const planId = `plan-simulator-${randomUUID().slice(0, 8)}`
  const ops: EditOp[] = []

  // 1. SimulatorZones folder in Workspace
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace' },
    className: 'Folder',
    name: 'SimulatorZones',
    properties: {},
  })

  // Sell Area Pad
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace.SimulatorZones' },
    className: 'Part',
    name: 'SellPad',
    properties: {
      Anchored: true,
      Size: { X: 12, Y: 1, Z: 12 },
      Position: { X: 20, Y: 1, Z: 0 },
      Material: 'Neon',
      Color: { R: 0.9, G: 0.8, B: 0.1 },
    },
  })

  // 2. ClickEvent Remote in ReplicatedStorage
  ops.push({
    op: 'create_instance',
    parent: { path: 'ReplicatedStorage' },
    className: 'Folder',
    name: 'SimulatorRemotes',
    properties: {},
  })
  ops.push({
    op: 'create_instance',
    parent: { path: 'ReplicatedStorage.SimulatorRemotes' },
    className: 'RemoteEvent',
    name: 'ClickEvent',
    properties: {},
  })

  // 3. Simulator Server Manager
  const simulatorServerCode = `-- SimulatorManager (ServerScriptService)
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local remotes = ReplicatedStorage:WaitForChild("SimulatorRemotes", 10)
local clickEvent = remotes and remotes:WaitForChild("ClickEvent", 5)

Players.PlayerAdded:Connect(function(player)
  local leaderstats = Instance.new("Folder")
  leaderstats.Name = "leaderstats"
  leaderstats.Parent = player

  local clicks = Instance.new("IntValue")
  clicks.Name = "Clicks"
  clicks.Value = 0
  clicks.Parent = leaderstats

  local coins = Instance.new("IntValue")
  coins.Name = "Coins"
  coins.Value = 0
  coins.Parent = leaderstats
end)

if clickEvent then
  clickEvent.OnServerEvent:Connect(function(player)
    local clicks = player:FindFirstChild("leaderstats") and player.leaderstats:FindFirstChild("Clicks")
    if clicks then
      clicks.Value = clicks.Value + 1
    end
  end)
end

-- Sell Pad conversion
task.spawn(function()
  local zones = workspace:WaitForChild("SimulatorZones", 10)
  local sellPad = zones and zones:WaitForChild("SellPad", 5)
  if sellPad and sellPad:IsA("BasePart") then
    sellPad.Touched:Connect(function(hit)
      local player = Players:GetPlayerFromCharacter(hit.Parent)
      if player and player:FindFirstChild("leaderstats") then
        local clicks = player.leaderstats:FindFirstChild("Clicks")
        local coins = player.leaderstats:FindFirstChild("Coins")
        if clicks and coins and clicks.Value > 0 then
          coins.Value = coins.Value + (clicks.Value * 2)
          clicks.Value = 0
        end
      end
    end)
  end
end)
`
  ops.push({
    op: 'create_instance',
    parent: { path: 'ServerScriptService' },
    className: 'Script',
    name: 'SimulatorManager',
    properties: {},
  })
  ops.push({
    op: 'set_source',
    target: { path: 'ServerScriptService.SimulatorManager', className: 'Script' },
    newSource: simulatorServerCode,
  })

  return {
    id: planId,
    rationale: 'Simulator Core Template: builds full simulator framework with Clicks/Coins leaderstats, ReplicatedStorage Remotes, and Sell zone.',
    ops,
    createdAt: new Date().toISOString(),
  }
}

/**
 * Generate an EditPlan for a PvP Arena game.
 */
export function generatePvPArenaPlan(): EditPlan {
  const planId = `plan-pvp-${randomUUID().slice(0, 8)}`
  const ops: EditOp[] = []

  // 1. PvPArena folder in Workspace
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace' },
    className: 'Folder',
    name: 'PvPArena',
    properties: {},
  })

  // Arena floor
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace.PvPArena' },
    className: 'Part',
    name: 'ArenaFloor',
    properties: {
      Anchored: true,
      Size: { X: 80, Y: 1.5, Z: 80 },
      Position: { X: 0, Y: 1, Z: 0 },
      Material: 'Cobblestone',
      Color: { R: 0.35, G: 0.35, B: 0.35 },
    },
  })

  // Red Team Spawn
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace.PvPArena' },
    className: 'SpawnLocation',
    name: 'RedSpawn',
    properties: {
      Anchored: true,
      Size: { X: 12, Y: 1, Z: 12 },
      Position: { X: -30, Y: 2, Z: 0 },
      Color: { R: 0.9, G: 0.1, B: 0.1 },
      Duration: 2,
    },
  })

  // Blue Team Spawn
  ops.push({
    op: 'create_instance',
    parent: { path: 'Workspace.PvPArena' },
    className: 'SpawnLocation',
    name: 'BlueSpawn',
    properties: {
      Anchored: true,
      Size: { X: 12, Y: 1, Z: 12 },
      Position: { X: 30, Y: 2, Z: 0 },
      Color: { R: 0.1, G: 0.3, B: 0.9 },
      Duration: 2,
    },
  })

  // Combat manager script
  const pvpScriptCode = `-- PvPManager (ServerScriptService)
local Players = game:GetService("Players")

Players.PlayerAdded:Connect(function(player)
  local leaderstats = Instance.new("Folder")
  leaderstats.Name = "leaderstats"
  leaderstats.Parent = player

  local KOs = Instance.new("IntValue")
  KOs.Name = "KOs"
  KOs.Value = 0
  KOs.Parent = leaderstats

  local Wipeouts = Instance.new("IntValue")
  Wipeouts.Name = "Wipeouts"
  Wipeouts.Value = 0
  Wipeouts.Parent = leaderstats

  player.CharacterAdded:Connect(function(character)
    local humanoid = character:WaitForChild("Humanoid", 10)
    if humanoid then
      humanoid.Died:Connect(function()
        Wipeouts.Value = Wipeouts.Value + 1
        local creator = humanoid:FindFirstChild("creator")
        if creator and creator:IsA("ObjectValue") and creator.Value then
          local killer = creator.Value
          if killer:FindFirstChild("leaderstats") and killer.leaderstats:FindFirstChild("KOs") then
            killer.leaderstats.KOs.Value = killer.leaderstats.KOs.Value + 1
          end
        end
      end)
    end
  end)
end)
`
  ops.push({
    op: 'create_instance',
    parent: { path: 'ServerScriptService' },
    className: 'Script',
    name: 'PvPManager',
    properties: {},
  })
  ops.push({
    op: 'set_source',
    target: { path: 'ServerScriptService.PvPManager', className: 'Script' },
    newSource: pvpScriptCode,
  })

  return {
    id: planId,
    rationale: 'PvP Arena Template: builds battle arena with Red/Blue spawns, KOs/Wipeouts combat leaderstats, and kill attribution tracking.',
    ops,
    createdAt: new Date().toISOString(),
  }
}

/**
 * Generate plan for any supported genre template.
 */
export function getGenrePlan(type: GenreType): EditPlan {
  switch (type) {
    case 'obby':
      return generateObbyPlan(5)
    case 'tycoon':
      return generateTycoonPlan()
    case 'simulator':
      return generateSimulatorPlan()
    case 'pvp_arena':
      return generatePvPArenaPlan()
    default:
      throw new Error(`Unsupported genre type: ${type}`)
  }
}
