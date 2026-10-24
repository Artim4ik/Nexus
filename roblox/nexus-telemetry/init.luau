--!strict
--[[
	NEXUS Telemetry (server module)

	Lightweight, batched, rate-limited gameplay telemetry for NEXUS LiveOps.

	Events flow: LocalScripts → NexusTelemetry RemoteEvent → this module →
	  (a) official Roblox AnalyticsService where supported (best-effort pcall)
	  (b) optional HTTPS batch ingestion to your self-hosted NEXUS Hub
	      (POST /api/telemetry/batch, header `x-nexus-ingest-key`)

	Safety:
	  - The ingest key is a WORKSPACE key (rotatable), never a user credential.
	  - Never point ingestUrl at a dev machine exposed to the public internet;
	    use your hub behind HTTPS (or Tailscale/VPN for private testing).

	Usage (server):
	  local Telemetry = require(ReplicatedStorage.Packages.NexusTelemetry)
	  Telemetry.init({
	  	gameId = "your-universe-id",
	  	ingestUrl = "https://hub.example.com",     -- optional
	  	ingestKey = "nxk_...",                      -- optional
	  })
	  Telemetry.track("first_throw", { distance = 42 }, player)

	Usage (client): see client.luau (TelemetryClient.track).
]]

local Players = game:GetService("Players")
local HttpService = game:GetService("HttpService")
local RunService = game:GetService("RunService")
local AnalyticsService = game:GetService("AnalyticsService")

export type EventConfig = {
	oncePerSession: boolean?, -- fire only the first time per session (first_throw, first_reward...)
	ratePerMinute: number?, -- server-side rate limit for this event
}

export type TelemetryConfig = {
	gameId: string,
	ingestUrl: string?, -- hub base URL; when nil, no network ingestion
	ingestKey: string?,
	batchSize: number?, -- default 32 (max 128, hub enforces)
	flushIntervalSec: number?, -- default 15
	useAnalyticsService: boolean?, -- default true
	debug: boolean?, -- print queued events
	customEvents: { [string]: EventConfig }?, -- project-specific instrumentation
}

-- Built-in taxonomy (mirrors TELEMETRY_EVENT_NAMES in @nexus/shared).
local BUILTIN_EVENTS: { [string]: EventConfig } = {
	session_start = { oncePerSession = true },
	tutorial_start = { oncePerSession = true },
	tutorial_step = { ratePerMinute = 60 },
	tutorial_abandon = { oncePerSession = true },
	tutorial_complete = { oncePerSession = true },
	training_start = { oncePerSession = true },
	first_throw = { oncePerSession = true },
	first_reward = { oncePerSession = true },
	upgrade_interact = { ratePerMinute = 30 },
	world_transition = { ratePerMinute = 20 },
	rebirth = { ratePerMinute = 10 },
	purchase_interact = { ratePerMinute = 30 },
	client_error = { ratePerMinute = 30 },
	server_error = { ratePerMinute = 30 },
}

local NAME_PATTERN = "^%l[%l%d_]*$"
local MAX_DATA_FIELDS = 16
local MAX_EVENT_NAME_LEN = 64

local Telemetry = {}

local config: TelemetryConfig
local queue: { { seq: number, name: string, ts: number, playerId: string, sessionId: string, data: { [string]: unknown } } } = {}
local seqCounter = 0
local sessions: { [Player]: string } = {}
local firedOnce: { [string]: { [string]: boolean } } = {} -- [playerId][eventName]
local rateBuckets: { [string]: { [string]: { count: number, windowStartSec: number } } } = {}
local remoteEvent: RemoteEvent?
local flushConnection: RBXScriptConnection?
local initialized = false

local function logDebug(...)
	if config and config.debug then
		print("[NexusTelemetry]", ...)
	end
end

local function eventConfig(name: string): EventConfig
	local custom = config.customEvents
	if custom and custom[name] then
		return custom[name]
	end
	return BUILTIN_EVENTS[name] or { ratePerMinute = 20 }
end

local function validName(name: string): boolean
	return type(name) == "string" and #name >= 2 and #name <= MAX_EVENT_NAME_LEN and name:match(NAME_PATTERN) ~= nil
end

local function sanitizeData(data: unknown): { [string]: unknown }
	if type(data) ~= "table" then
		return {}
	end
	local out: { [string]: unknown } = {}
	local count = 0
	for k, v in pairs(data :: { [string]: unknown }) do
		if type(k) ~= "string" or count >= MAX_DATA_FIELDS then
			continue
		end
		local t = type(v)
		if t == "string" or t == "number" or t == "boolean" then
			out[k] = v
		end
		count += 1
	end
	return out
end

local function allowedByRate(playerId: string, name: string): boolean
	local cfg = eventConfig(name)
	local limit = cfg.ratePerMinute or 20
	local now = os.clock()
	local playerBuckets = rateBuckets[playerId]
	if not playerBuckets then
		playerBuckets = {}
		rateBuckets[playerId] = playerBuckets
	end
	local bucket = playerBuckets[name]
	if not bucket or (now - bucket.windowStartSec) > 60 then
		playerBuckets[name] = { count = 1, windowStartSec = now }
		return true
	end
	if bucket.count >= limit then
		return false
	end
	bucket.count += 1
	return true
end

local function allowedOnce(playerId: string, name: string): boolean
	local cfg = eventConfig(name)
	if not cfg.oncePerSession then
		return true
	end
	local fired = firedOnce[playerId]
	if not fired then
		fired = {}
		firedOnce[playerId] = fired
	end
	if fired[name] then
		return false
	end
	fired[name] = true
	return true
end

local function officialAnalytics(player: Player?, name: string, data: { [string]: unknown })
	-- Best-effort official analytics; signatures differ across Studio
	-- versions, so every call is guarded.
	if player == nil then
		return
	end
	pcall(function()
		AnalyticsService:LogCustomEvent(player :: Player, name, name)
	end)
	if name == "tutorial_step" then
		local step = tostring(data["step"] or "")
		pcall(function()
			AnalyticsService:LogOnboardingFunnelStepEvent(player :: Player, step, true)
		end)
	end
end

local function batchSize(): number
	local n = config.batchSize or 32
	if n > 128 then
		return 128
	end
	return n
end

local function postBatch(events)
	if not config.ingestUrl or not config.ingestKey or #events == 0 then
		return
	end
	local body = HttpService:JSONEncode({
		schema = 1,
		gameId = config.gameId,
		events = events,
		clientVersion = "luau-1",
	})
	local url = (config.ingestUrl :: string):gsub("/$", "") .. "/api/telemetry/batch"
	local ok = pcall(function()
		HttpService:PostAsync(
			url,
			body,
			Enum.HttpContentType.ApplicationJson,
			false,
			{ ["x-nexus-ingest-key"] = config.ingestKey }
		)
	end)
	if not ok then
		logDebug("ingest failed; re-queuing", #events, "events")
		for _, ev in events do
			table.insert(queue, ev)
		end
	end
end

function Telemetry.flush()
	if #queue == 0 then
		return
	end
	local batch = {}
	local take = math.min(#queue, batchSize())
	for _ = 1, take do
		table.insert(batch, table.remove(queue, 1))
	end
	postBatch(batch)
end

-- Public: record an event (server side).
function Telemetry.track(name: string, data: unknown, player: Player?)
	if not initialized then
		error("[NexusTelemetry] call init() before track()", 2)
	end
	if not validName(name) then
		logDebug("rejected invalid event name", tostring(name))
		return
	end
	local playerId = player and player.UserId and tostring(player.UserId) or "0"
	if not allowedByRate(playerId, name) then
		return
	end
	if player ~= nil and not allowedOnce(playerId, name) then
		return
	end
	if player ~= nil then
		officialAnalytics(player, name, sanitizeData(data))
	end
	seqCounter += 1
	local entry = {
		seq = seqCounter,
		name = name,
		ts = os.time() * 1000,
		playerId = HttpService:GenerateGUID(false) == "" and playerId or playerId, -- stable id string
		sessionId = (player and sessions[player]) or "server",
		data = sanitizeData(data),
	}
	table.insert(queue, entry)
	logDebug("queued", name, "q=", #queue)
	if #queue >= batchSize() then
		Telemetry.flush()
	end
end

function Telemetry.init(cfg: TelemetryConfig)
	if initialized then
		return
	end
	if RunService:IsClient() then
		error("[NexusTelemetry] init() is server-only; clients use the client module", 2)
	end
	config = cfg
	initialized = true

	-- Remote plumbing for LocalScripts
	local folder = script:FindFirstChild("NexusTelemetry")
	if not folder then
		folder = Instance.new("Folder")
		folder.Name = "NexusTelemetry"
		folder.Parent = script
	end
	local remote = folder:FindFirstChild("Track") :: RemoteEvent?
	if not remote then
		remote = Instance.new("RemoteEvent")
		remote.Name = "Track"
		remote.Parent = folder
	end
	remoteEvent = remote
	(remote :: RemoteEvent).OnServerEvent:Connect(function(player: Player, name: unknown, data: unknown)
		if type(name) ~= "string" then
			return
		end
		Telemetry.track(name, data, player)
	end)

	Players.PlayerAdded:Connect(function(player: Player)
		local sessionId = HttpService:GenerateGUID(false)
		sessions[player] = sessionId
		firedOnce[tostring(player.UserId)] = {}
		Telemetry.track("session_start", { joinTime = os.time() }, player)
	end)
	Players.PlayerRemoving:Connect(function(player: Player)
		sessions[player] = nil
		firedOnce[tostring(player.UserId)] = nil
		rateBuckets[tostring(player.UserId)] = nil
	end)

	flushConnection = RunService.Heartbeat:Connect(function()
		-- cheap interval via accumulator
		telemetryClockSec += 1 / 60
	end)
	task.spawn(function()
		while true do
			task.wait(config.flushIntervalSec or 15)
			Telemetry.flush()
		end
	end)

	game:BindToClose(function()
		Telemetry.flush()
	end)
end

-- module-level accumulator (kept for future time-based sampling)
local telemetryClockSec = 0

return Telemetry
