--!strict
--[[
	NexusTelemetry — lightweight Luau telemetry for NEXUS LiveOps.

	- Buffers events and ships batches to a NEXUS hub (POST /api/telemetry/batch
	  with the "x-nexus-ingest-key" header).
	- Mirrors every event to the official AnalyticsService when enabled.
	- NEVER yields from track(), NEVER throws into game code: all network work
	  happens on a background task with pcall + bounded retries.

	Wire format (must match @nexus/shared telemetry.ts):
		{
			"schema": 1,
			"gameId": string,
			"events": [{
				"seq": number, "name": string, "ts": number,
				"playerId": string, "sessionId": string, "data": {},
			}],
			"clientVersion": string,
		}
]]

local HttpService = game:GetService("HttpService")
local AnalyticsService = game:GetService("AnalyticsService")

export type Config = {
	ingestUrl: string?, -- e.g. "https://hub.example.com/api/telemetry/batch"
	ingestKey: string?,
	gameId: string,
	batchSize: number?, -- flush after N buffered events (default 16)
	flushIntervalSeconds: number?, -- periodic flush (default 30)
	useRobloxAnalytics: boolean?, -- mirror via AnalyticsService (default true)
	clientVersion: string?,
}

type TelemetryEvent = {
	seq: number,
	name: string,
	ts: number,
	playerId: string,
	sessionId: string,
	data: { [string]: any },
}

type Batch = {
	schema: number,
	gameId: string,
	events: { TelemetryEvent },
	clientVersion: string,
}

local DEFAULT_BATCH_SIZE = 16
local DEFAULT_FLUSH_INTERVAL = 30
local MAX_RETRIES = 2 -- 1 initial attempt + 2 retries; then the batch is dropped

local config: Config
local initialized = false
local playerId = ""
local sessionId = ""
local seq = 0
local buffer: { TelemetryEvent } = {}
local flushing = false

local function mirrorToRobloxAnalytics(name: string)
	if config.useRobloxAnalytics == false then
		return
	end
	-- Official API; args beyond the name are optional but value=1 is accepted.
	pcall(function()
		AnalyticsService:LogCustomEvent(name, 1)
	end)
end

local function buildBatch(events: { TelemetryEvent }): Batch
	return {
		schema = 1,
		gameId = config.gameId,
		events = events,
		clientVersion = config.clientVersion or "0",
	}
end

local function postBatch(events: { TelemetryEvent }): boolean
	if config.ingestUrl == nil or config.ingestUrl == "" then
		return false -- local/analytics-only mode
	end
	local body: string
	local okEncode, encodeErr = pcall(function()
		body = HttpService:JSONEncode(buildBatch(events))
	end)
	if not okEncode then
		warn("[NexusTelemetry] JSONEncode failed: " .. tostring(encodeErr))
		return false
	end

	local headers: { [string]: string } = {
		["Content-Type"] = "application/json",
	}
	if config.ingestKey ~= nil and config.ingestKey ~= "" then
		headers["x-nexus-ingest-key"] = config.ingestKey
	end

	for attempt = 0, MAX_RETRIES do
		local ok, response = pcall(function()
			return HttpService:RequestAsync({
				Url = config.ingestUrl :: string,
				Method = Enum.HttpMethod.Post,
				Headers = headers,
				Body = body,
			})
		end)
		if ok and typeof(response) == "table" and response.Success then
			return true
		end
		if attempt < MAX_RETRIES then
			-- Bounded backoff before retry; failures never propagate to callers.
			task.wait(1 + attempt * 2)
		end
	end
	warn(("[NexusTelemetry] dropping batch of %d events after %d attempts"):format(#events, MAX_RETRIES + 1))
	return false
end

local function flushInternal(): ()
	if flushing then
		return -- one in-flight flush at a time; buffer keeps accumulating
	end
	flushing = true
	while #buffer > 0 do
		local batch: { TelemetryEvent } = table.clone(buffer)
		table.clear(buffer)
		if not postBatch(batch) then
			break -- network is unhappy; keep remaining events for the next tick
		end
	end
	flushing = false
end

local NexusTelemetry = {}

function NexusTelemetry.init(cfg: Config): ()
	assert(cfg ~= nil, "NexusTelemetry.init: config required")
	assert(cfg.gameId ~= nil and cfg.gameId ~= "", "NexusTelemetry.init: gameId required")
	config = {
		ingestUrl = cfg.ingestUrl,
		ingestKey = cfg.ingestKey,
		gameId = cfg.gameId,
		batchSize = cfg.batchSize or DEFAULT_BATCH_SIZE,
		flushIntervalSeconds = cfg.flushIntervalSeconds or DEFAULT_FLUSH_INTERVAL,
		useRobloxAnalytics = if cfg.useRobloxAnalytics == nil then true else cfg.useRobloxAnalytics,
		clientVersion = cfg.clientVersion,
	}
	playerId = HttpService:GenerateGUID(false)
	sessionId = HttpService:GenerateGUID(false)
	initialized = true

	local interval = (config.flushIntervalSeconds or DEFAULT_FLUSH_INTERVAL) :: number
	task.spawn(function()
		while true do
			task.wait(interval)
			if #buffer > 0 then
				pcall(flushInternal)
			end
		end
	end)
end

function NexusTelemetry.track(name: string, data: { [string]: any }?): ()
	if not initialized then
		return -- game code must never break because telemetry was not wired up
	end
	seq += 1
	local event: TelemetryEvent = {
		seq = seq,
		name = name,
		ts = DateTime.now().UnixTimestampMillis,
		playerId = playerId,
		sessionId = sessionId,
		data = data or {},
	}
	table.insert(buffer, event)
	mirrorToRobloxAnalytics(name)

	if #buffer >= (config.batchSize or DEFAULT_BATCH_SIZE) then
		task.spawn(function()
			pcall(flushInternal)
		end)
	end
end

function NexusTelemetry.sessionStart(): ()
	NexusTelemetry.track("session_start")
end

function NexusTelemetry.trackError(scope: string, err: string): ()
	local isServer = game:GetService("RunService"):IsServer()
	NexusTelemetry.track(if isServer then "server_error" else "client_error", {
		scope = scope,
		error = string.sub(tostring(err), 1, 512),
	})
end

function NexusTelemetry.flushNow(): ()
	if not initialized then
		return
	end
	pcall(flushInternal)
end

-- Deep activity tracking (client-only). Returns the AutoInstrument module;
-- nil on the server (server scripts must not call start()).
function NexusTelemetry.autoInstrument()
	if game:GetService("RunService"):IsServer() then
		return nil
	end
	local ok, mod = pcall(function()
		return (script :: Instance).Parent:WaitForChild("autoinstrument.client")
	end)
	if ok and mod then
		return require(mod :: ModuleScript)
	end
	return nil
end

return NexusTelemetry
