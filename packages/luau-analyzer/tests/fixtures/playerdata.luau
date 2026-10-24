-- PlayerData persistence module: reads and writes the PlayerData store.
local DataStoreService = game:GetService("DataStoreService")
local Players = game:GetService("Players")

local store = DataStoreService:GetDataStore("PlayerData")

local PlayerData = {}

function PlayerData.load(player: Player)
	return store:GetAsync("player_" .. tostring(player.UserId))
end

function PlayerData.save(player: Player, data: {})
	store:UpdateAsync("player_" .. tostring(player.UserId), function()
		return data
	end)
	store:SetAsync("backup_" .. tostring(player.UserId), data)
end

return PlayerData
