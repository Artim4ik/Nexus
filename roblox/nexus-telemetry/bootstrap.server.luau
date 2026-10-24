--!strict
--[[
	NexusTelemetry bootstrap (ServerScriptService).

	Single place to configure the telemetry package for your experience.
	Replace the placeholders and delete what you do not use. NEXUS never
	publishes changes to live places automatically — this file is yours.
]]

local NexusTelemetry = require(game:GetService("ReplicatedStorage"):WaitForChild("NexusTelemetry"))
local Server = require(NexusTelemetry.server)
local Client = require(NexusTelemetry.client)

-- 1) Server relay: batches validated client events to your NEXUS hub.
Server.init({
	-- Tailscale/hosted hub address. Keep this PRIVATE to your tailnet;
	-- the ingest key authorizes writes.
	ingestUrl = "http://100.example.example:8787/api/telemetry/batch",
	ingestKey = "REPLACE_WITH_WORKSPACE_INGEST_KEY",
	gameId = "REPLACE_WITH_UNIVERSE_ID",

	-- Optional tuning (defaults shown):
	-- batchSize = 32,
	-- flushIntervalSeconds = 20,
	-- rateLimit = { capacity = 30, refillPerSecond = 0.5 },
	-- remoteName = "NexusTelemetryEvent",
})

-- 2) Client sender wiring (in your LocalScripts you can also require
--    NexusTelemetry.client directly; this only pre-warms defaults).
Client.init({
	useRobloxAnalytics = true, -- mirror to the official AnalyticsService
})

-- 3) Optional: capture server runtime errors into LiveOps.
local ScriptContext = game:GetService("ScriptContext")
ScriptContext.Error:Connect(function(message, stack, scriptInstance)
	local label = if scriptInstance ~= nil then scriptInstance:GetFullName() else "?"
	Server.trackServerError(label, ("%s\n%s"):format(tostring(message), tostring(stack)))
end)
