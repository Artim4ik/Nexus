-- Tutorial client: fires ThrowRequest, invokes GetData and tracks tutorial_step.
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local remotes = require(game.ReplicatedStorage.Shared.Remotes)

local ThrowRequest = remotes:WaitForChild("ThrowRequest")
local GetData = remotes:WaitForChild("GetData")

local function throwTarget(village)
	ThrowRequest:FireServer(village, "torch")
end

local function loadData()
	return GetData:InvokeServer()
end

NexusTelemetry:Track("tutorial_step", { step = 1 })

throwTarget("windmill")
loadData()
