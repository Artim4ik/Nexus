--!strict
--[[
	NexusTelemetry.AutoInstrument — drop-in deep activity tracking (client).

	One LocalScript call tracks ALL of the following WITHOUT touching game code:
	  • every button press in PlayerGui (ui_click + element name & screen),
	    including buttons created later (DescendantAdded watcher)
	  • ProximityPrompts triggered (mechanic_use)
	  • zones entered via Zone checkpoints (zone_enter) — Parts named
	    "NexusZone_<name>" or tagged with CollectionService "nexus_zone"
	  • distance walked (distance_milestone every 100 studs)
	  • session heartbeat every 60s (session_heartbeat → time in game)
	  • idle detection (idle_timeout after 3 min without input)
	  • social/friends panel open (social_open via CoreGui activate signal
	    is not scriptable; wired to a custom event "nexus_social_open" if fired)

	Usage (StarterPlayerScripts, after Telemetry client init):
		local Telemetry = require(game:GetService("ReplicatedStorage").NexusTelemetry)
		Telemetry.AutoInstrument.start()
]]

local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local CollectionService = game:GetService("CollectionService")
local UserInputService = game:GetService("UserInputService")

local AutoInstrument = {}

local started = false
local clickCounts: { [string]: number } = {}
local mechanicCounts: { [string]: number } = {}
local lastMilestone = 0
local lastInput = os.clock()

local function track(name: string, data: { [string]: any }?)
	local remote = game:GetService("ReplicatedStorage"):FindFirstChild("NexusTelemetryEvent")
	if remote and remote:IsA("RemoteEvent") then
		remote:FireServer(name, data or {})
	end
end

local function screenOf(inst: Instance): string
	-- walk up to the ScreenGui to attribute clicks to a screen
	local cur = inst
	while cur and cur.Parent do
		if cur:IsA("ScreenGui") then
			return cur.Name
		end
		cur = cur.Parent
	end
	return "unknown"
end

local function hookButton(button: GuiButton)
	if button:GetAttribute("nexus_tracked") then
		return
	end
	button:SetAttribute("nexus_tracked", true)
	button.Activated:Connect(function()
		local key = screenOf(button) .. "/" .. button.Name
		clickCounts[key] = (clickCounts[key] or 0) + 1
		track("ui_click", { element = button.Name, screen = screenOf(button), count = clickCounts[key] })
	end)
end

local function hookPlayerGui(playerGui: Instance)
	for _, d in playerGui:GetDescendants() do
		if d:IsA("GuiButton") then
			hookButton(d)
		end
	end
	playerGui.DescendantAdded:Connect(function(d)
		if d:IsA("GuiButton") then
			task.defer(hookButton, d)
		end
	end)
end

local function hookZones()
	local function hookPart(part: BasePart)
		local zoneName = string.match(part.Name, "^NexusZone_(.+)$") or part:GetAttribute("nexus_zone")
		if not zoneName then
			return
		end
		part.Touched:Connect(function(hit)
			local character = Players.LocalPlayer.Character
			if not character or hit ~= (character:FindFirstChild("HumanoidRootPart") :: BasePart) then
				return
			end
			track("zone_enter", { zone = zoneName, method = "walk" })
		end)
	end
	for _, part in CollectionService:GetTagged("nexus_zone") do
		if part:IsA("BasePart") then
			hookPart(part)
		end
	end
	CollectionService:GetInstanceAddedSignal("nexus_zone"):Connect(function(inst)
		if inst:IsA("BasePart") then
			hookPart(inst)
		end
	end)
	workspace.DescendantAdded:Connect(function(d)
		if d:IsA("BasePart") and string.match(d.Name, "^NexusZone_") then
			task.defer(hookPart, d)
		end
	end)
end

local function startMovementTracking()
	RunService.Heartbeat:Connect(function()
		local character = Players.LocalPlayer.Character
		local root = character and character:FindFirstChild("HumanoidRootPart")
		if not root or not root:IsA("BasePart") then
			return
		end
		local d = root.Position.Magnitude
		if d - lastMilestone >= 100 then
			lastMilestone = d
			track("distance_milestone", { meters = math.floor(d) })
		end
	end)
end

local function startHeartbeat()
	task.spawn(function()
		local minutes = 0
		while true do
			task.wait(60)
			minutes += 1
			track("session_heartbeat", { minutes = minutes })
			-- idle check
			if os.clock() - lastInput > 180 then
				track("idle_timeout", { minutes = minutes })
			end
		end
	end)
end

local function startInputTracking()
	UserInputService.InputBegan:Connect(function(input, processed)
		lastInput = os.clock()
		if processed then
			return
		end
		if input.UserInputType == Enum.UserInputType.Gamepad1 or input.KeyCode ~= Enum.KeyCode.Unknown then
			local actionName = tostring(input.KeyCode ~= Enum.KeyCode.Unknown and input.KeyCode or input.UserInputType)
			track("input_action", { action = actionName })
		end
	end)
end

local function startPrompts()
	workspace.DescendantAdded:Connect(function(d)
		if d:IsA("ProximityPrompt") and not d:GetAttribute("nexus_tracked") then
			d:SetAttribute("nexus_tracked", true)
			local mechanic = d:GetAttribute("nexus_mechanic") or d.ActionText
			d.Triggered:Connect(function()
				local key = tostring(mechanic)
				mechanicCounts[key] = (mechanicCounts[key] or 0) + 1
				track("mechanic_use", { mechanic = key, count = mechanicCounts[key] })
			end)
		end
	end)
end

function AutoInstrument.start()
	if started then
		return
	end
	started = true

	local player = Players.LocalPlayer
	if player then
		local pg = player:FindFirstChildOfClass("PlayerGui")
		if pg then
			hookPlayerGui(pg)
		else
			player.ChildAdded:Connect(function(child)
				if child:IsA("PlayerGui") then
					hookPlayerGui(child)
				end
			end)
		end
	end

	hookZones()
	startPrompts()
	startMovementTracking()
	startHeartbeat()
	startInputTracking()

	-- game code can fire deep events without wiring anything else:
	-- game:GetService("ReplicatedStorage"):WaitForChild("nexus_social_open")
	local rs = game:GetService("ReplicatedStorage")
	local social = rs:FindFirstChild("nexus_social_open")
	if social and social:IsA("BindableEvent") then
		social.Event:Connect(function(context: string?)
			track("social_open", { context = context or "manual" })
		end)
	end
end

return AutoInstrument
