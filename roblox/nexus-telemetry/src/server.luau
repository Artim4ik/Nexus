--!strict
--[[
	NexusTelemetry.Server — authoritative server-side relay.

	Clients cannot call HttpService, so the secure flow is:
		client.track(name, data) → RemoteEvent → THIS MODULE (validates,
		rate-limits, stamps identity) → batched POST to the NEXUS hub
		(x-nexus-ingest-key header).

	Anti-spoofing: playerId/sessionId/ts/seq are stamped SERVER-side from the
	authenticated Player object; clients only choose (name, data).

	Services are resolved lazily and can be injected for Lune tests via
	`__setServices`, so the module requires cleanly outside Roblox.
]]

-- Dual-environment require: `script` exists in Roblox; in Lune (tests) use a
-- path relative to this file.
local Events
do
	local ok, mod = pcall(function()
		return require(script.Parent.events)
	end)
	Events = if ok then mod else require("./events")
end

export type ServerConfig = {
	ingestUrl: string, -- e.g. "http://100.x.y.z:8787/api/telemetry/batch"
	ingestKey: string,
	gameId: string,
	remoteName: string?, -- RemoteEvent name in ReplicatedStorage (default "NexusTelemetryEvent")
	batchSize: number?, -- default 32
	flushIntervalSeconds: number?, -- default 20; 0 disables the periodic loop
	rateLimit: { capacity: number?, refillPerSecond: number? }?, -- default 30 / 0.5
	clientVersion: string?,
	-- test-only: do not spawn the periodic flush loop or BindToClose hook
	startLoop: boolean?,
}

type TelemetryEvent = {
	seq: number,
	name: string,
	ts: number,
	playerId: string,
	sessionId: string,
	data: { [string]: any },
}

local DEFAULT_BATCH_SIZE = 32
local DEFAULT_FLUSH_INTERVAL = 20
local DEFAULT_CAPACITY = 30
local DEFAULT_REFILL = 0.5
local MAX_EVENTS_PER_BATCH = 128 -- hub ingest schema cap
local MAX_RETRIES = 2

-- Injectable service table (tests); nil in production → real game services.
local injected: { [string]: any }? = nil

-- Roblox exposes `task` as a global; Lune ships it as the "@lune/task"
-- module. Resolve once so retries/scheduling work in both environments.
local taskLib: any
do
	local okGlobal, global = pcall(function()
		return task
	end)
	if okGlobal and global ~= nil then
		taskLib = global
	else
		local okLune, luneTask = pcall(function()
			return require("@lune/task")
		end)
		if okLune then
			taskLib = luneTask
		end
	end
end

local function backoff(seconds: number)
	if taskLib ~= nil then
		pcall(function()
			taskLib.wait(seconds)
		end)
	end
end

local function spawn(fn: () -> ())
	if taskLib ~= nil then
		pcall(function()
			taskLib.spawn(fn)
		end)
	else
		pcall(fn)
	end
end

local function getService(name: string): any
	if injected ~= nil then
		local svc = (injected :: { [string]: any })[name]
		if svc ~= nil then
			return svc
		end
	end
	local ok, result = pcall(function()
		return game:GetService(name)
	end)
	if ok then
		return result
	end
	return nil
end

local config: ServerConfig? = nil
local buffer: { TelemetryEvent } = {}
local perPlayerSeq: { [string]: number } = {}
local perPlayerSession: { [string]: string } = {}
local buckets: { [string]: { tokens: number, last: number } } = {}
local lastWarn: { [string]: number } = {}
local serverSeq = 0
local initialized = false
local remote: any = nil

local function now(): number
	return os.clock()
end

local function wallClockMs(): number
	local ok, result = pcall(function()
		return DateTime.now().UnixTimestampMillis
	end)
	if ok and typeof(result) == "number" then
		return result
	end
	return os.time() * 1000 -- Lune/tests: whole-second UTC ms
end

local function guid(): string
	local http = getService("HttpService")
	if http ~= nil then
		local ok, value = pcall(function()
			return http:GenerateGUID(false)
		end)
		if ok then
			return value :: string
		end
	end
	-- Lune/tests fallback: still unique enough per server process.
	return ("sess-%d-%d"):format(math.floor(os.time() * 1000), math.random(1, 2 ^ 30))
end

local function allow(playerId: string): boolean
	local capacity = (config :: ServerConfig).rateLimit and ((config :: ServerConfig).rateLimit :: any).capacity
		or DEFAULT_CAPACITY
	local refill = (config :: ServerConfig).rateLimit and ((config :: ServerConfig).rateLimit :: any).refillPerSecond
		or DEFAULT_REFILL
	local bucket = buckets[playerId]
	local t = now()
	if bucket == nil then
		bucket = { tokens = capacity :: number, last = t }
		buckets[playerId] = bucket
	end
	bucket.tokens = math.min(capacity :: number, bucket.tokens + (t - bucket.last) * (refill :: number))
	bucket.last = t
	if bucket.tokens >= 1 then
		bucket.tokens -= 1
		return true
	end
	local last = lastWarn[playerId] or 0
	if t - last > 10 then
		lastWarn[playerId] = t
		warn(("[NexusTelemetry] rate limit exceeded for player %s (events dropped)"):format(playerId))
	end
	return false
end

local function buildBatch(events: { TelemetryEvent }): { [string]: any }
	return {
		schema = 1,
		gameId = (config :: ServerConfig).gameId,
		events = events,
		clientVersion = (config :: ServerConfig).clientVersion or "0",
	}
end

local function postBatch(events: { TelemetryEvent }): boolean
	local cfg = config :: ServerConfig
	if cfg.ingestUrl == "" then
		return false -- hub disabled: analytics-only mode
	end
	local http = getService("HttpService")
	if http == nil then
		return false
	end
	local body: string
	local okEncode, encodeErr = pcall(function()
		body = http:JSONEncode(buildBatch(events))
	end)
	if not okEncode then
		warn("[NexusTelemetry] JSONEncode failed: " .. tostring(encodeErr))
		return false
	end

	for attempt = 0, MAX_RETRIES do
		local ok, response = pcall(function()
			return http:RequestAsync({
				Url = cfg.ingestUrl,
				Method = "POST",
				Headers = {
					["Content-Type"] = "application/json",
					["x-nexus-ingest-key"] = cfg.ingestKey,
				},
				Body = body,
			})
		end)
		if ok and type(response) == "table" and response.Success == true then
			return true
		end
		if attempt < MAX_RETRIES then
			backoff(1 + attempt * 2)
		end
	end
	warn(("[NexusTelemetry] dropping batch of %d events after %d attempts"):format(#events, MAX_RETRIES + 1))
	return false
end

local flushing = false

local function flushInternal(): boolean
	if flushing or #buffer == 0 then
		return true
	end
	flushing = true
	local sentAll = true
	while #buffer > 0 do
		local batch: { TelemetryEvent } = {}
		while #buffer > 0 and #batch < MAX_EVENTS_PER_BATCH do
			table.insert(batch, table.remove(buffer, 1) :: TelemetryEvent)
		end
		if not postBatch(batch) then
			-- network unhappy: push the batch back to the FRONT and retry later
			for i = #batch, 1, -1 do
				table.insert(buffer, 1, batch[i])
			end
			sentAll = false
			break
		end
	end
	flushing = false
	return sentAll
end

local function record(playerId: string, name: string, data: { [string]: any }): ()
	if not allow(playerId) then
		return
	end
	local sessionId = perPlayerSession[playerId]
	if sessionId == nil then
		sessionId = guid()
		perPlayerSession[playerId] = sessionId
	end
	local seq = (perPlayerSeq[playerId] or 0) + 1
	perPlayerSeq[playerId] = seq
	table.insert(buffer, {
		seq = seq,
		name = name,
		ts = wallClockMs(),
		playerId = playerId,
		sessionId = sessionId,
		data = data,
	})
	if #buffer >= ((config :: ServerConfig).batchSize or DEFAULT_BATCH_SIZE) then
		spawn(function()
			pcall(flushInternal)
		end)
	end
end

local Server = {}

function Server.init(cfg: ServerConfig): ()
	assert(cfg ~= nil, "NexusTelemetry.Server.init: config required")
	assert(cfg.gameId ~= nil and cfg.gameId ~= "", "gameId required")
	assert(cfg.ingestUrl ~= nil, "ingestUrl required (use '' for analytics-only)")
	assert(cfg.ingestKey ~= nil, "ingestKey required (use '' for analytics-only)")
	config = cfg
	initialized = true

	local replicatedStorage = getService("ReplicatedStorage")
	if replicatedStorage ~= nil then
		local remoteName = cfg.remoteName or "NexusTelemetryEvent"
		local ok, existing = pcall(function()
			return replicatedStorage:FindFirstChild(remoteName)
		end)
		remote = if ok and existing ~= nil then existing else nil
		if remote == nil then
			local okNew, created = pcall(function()
				local inst = Instance.new("RemoteEvent")
				inst.Name = remoteName
				inst.Parent = replicatedStorage
				return inst
			end)
			if okNew then
				remote = created
			else
				warn("[NexusTelemetry] could not create RemoteEvent: " .. tostring(created))
			end
		end
		if remote ~= nil then
			remote.OnServerEvent:Connect(function(player: Player, name: any, data: any)
				if typeof(name) ~= "string" then
					return
				end
				local okData, sanitized = Events.validate(name, data)
				if not okData then
					-- Ignore junk silently (single warn per player per 10s handled by limiter)
					return
				end
				record(tostring(player.UserId), name, sanitized :: { [string]: any })
			end)
		end
	end

	if cfg.startLoop ~= false then
		local interval = cfg.flushIntervalSeconds or DEFAULT_FLUSH_INTERVAL
		if interval > 0 then
			spawn(function()
				while true do
					backoff(interval)
					if #buffer > 0 then
						pcall(flushInternal)
					end
				end
			end)
		end
		-- Final flush when the server shuts down (bounded by Roblox's ~30s window).
		local okBind, bindErr = pcall(function()
			game:BindToClose(function()
				flushInternal()
			end)
		end)
		if not okBind then
			-- Lune/tests or BindToClose unavailable — acceptable
			local _ = bindErr
		end
	end
end

--- Server-generated event (authoritative identity "server").
function Server.trackServer(name: string, data: { [string]: any }?): ()
	if not initialized then
		return
	end
	local okData, sanitized = Events.validate(name, data)
	if not okData then
		warn(("[NexusTelemetry] server track rejected: %s"):format(tostring(sanitized)))
		return
	end
	serverSeq += 1
	table.insert(buffer, {
		seq = serverSeq,
		name = name,
		ts = wallClockMs(),
		playerId = "server",
		sessionId = "server",
		data = sanitized :: { [string]: any },
	})
end

function Server.trackServerError(scope: string, err: string): ()
	Server.trackServer("server_error", { scope = scope, error = string.sub(tostring(err), 1, 512) })
end

--- Flush now (also used by tests with startLoop=false).
function Server.flushNow(): boolean
	if not initialized then
		return true
	end
	local ok, result = pcall(flushInternal)
	return if ok then result :: boolean else false
end

--------------------------------------------------------------------
-- Test hooks (Lune): inject fake services and inspect state.
--------------------------------------------------------------------

function Server.__setServices(services: { [string]: any }?): ()
	injected = services
end

function Server.__state(): {
	buffered: number,
	buffer: { TelemetryEvent },
	players: { string },
}
	local players: { string } = {}
	for id in perPlayerSession do
		table.insert(players, id)
	end
	return { buffered = #buffer, buffer = buffer, players = players }
end

function Server.__reset(): ()
	buffer = {}
	perPlayerSeq = {}
	perPlayerSession = {}
	buckets = {}
	lastWarn = {}
	serverSeq = 0
	initialized = false
	config = nil
	remote = nil
end

return Server
