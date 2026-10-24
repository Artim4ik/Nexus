-- Analytics sink: logs custom and economy events through AnalyticsService.
local AnalyticsService = game:GetService("AnalyticsService")

local function onPlayerAdded(player: Player)
	AnalyticsService:LogCustomEvent("first_throw", player, { place = "tutorial" })
	AnalyticsService:LogEconomyEvent("coin_purchase", player, 25)
end

game:GetService("Players").PlayerAdded:Connect(onPlayerAdded)
game:GetService("AnalyticsService"):LogCustomEvent("session_start")
