-- Main server orchestrator: requires shared modules and binds remote handlers.
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local remotes = require(game.ReplicatedStorage.Shared.Remotes)
local Config = require(game:GetService("ReplicatedStorage").Shared.Config)
local PlayerData = require(script.Parent.PlayerData)

local Players = game:GetService("Players")

local function onThrow(player: Player, target: string)
	local data = PlayerData.load(player)
	data.lastTarget = target
	PlayerData.save(player, data)
end

remotes.ThrowRequest.OnServerEvent:Connect(onThrow)

remotes.GetData.OnServerInvoke = function(player: Player, key: string)
	return PlayerData.load(player)[key]
end

print("booted", #Players:GetPlayers())
