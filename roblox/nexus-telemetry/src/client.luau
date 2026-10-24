--!strict
--[[
	NexusTelemetry.Client — client-side sender.

	Performs the two client-safe telemetry paths:
	  1. Official AnalyticsService:LogCustomEvent mirror (client API), and
	  2. FireServer(name, data) on the shared RemoteEvent — the server relay
	     stamps identity and ships the batch to the NEXUS hub.

	Clients never touch HttpService and never hold the ingest key.
	Services resolve lazily; injectable via `__setServices` for Lune tests.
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

export type ClientConfig = {
	remoteName: string?, -- must match the server relay (default "NexusTelemetryEvent")
	useRobloxAnalytics: boolean?, -- default true
}

local injected: { [string]: any }? = nil
local config: ClientConfig? = nil
local remote: any = nil
local initialized = false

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

local function getRemote(): any
	if remote ~= nil then
		return remote
	end
	local cfg = config :: ClientConfig
	local remoteName = cfg.remoteName or "NexusTelemetryEvent"
	local replicatedStorage = getService("ReplicatedStorage")
	if replicatedStorage == nil then
		return nil
	end
	local ok, found = pcall(function()
		return replicatedStorage:WaitForChild(remoteName, 10)
	end)
	if ok and found ~= nil then
		remote = found
		return found
	end
	return nil
end

local function mirrorToAnalytics(name: string): ()
	if (config :: ClientConfig).useRobloxAnalytics == false then
		return
	end
	local analytics = getService("AnalyticsService")
	if analytics == nil then
		return
	end
	pcall(function()
		analytics:LogCustomEvent(name, 1)
	end)
end

local Client = {}

function Client.init(cfg: ClientConfig): ()
	assert(cfg ~= nil, "NexusTelemetry.Client.init: config required")
	config = cfg
	initialized = true
end

--- Track a gameplay event from the client. Never throws, never yields.
function Client.track(name: string, data: { [string]: any }?): ()
	if not initialized then
		return
	end
	-- Cheap local validation: unknown names never cross the wire.
	if not Events.isRegistered(name) then
		warn(("[NexusTelemetry] client dropped unknown event %q"):format(tostring(name)))
		return
	end
	mirrorToAnalytics(name)
	local target = getRemote()
	if target == nil then
		return -- server relay absent; analytics mirror may still have fired
	end
	pcall(function()
		target:FireServer(name, data or {})
	end)
end

--- Convenience wrappers for the canonical funnel events.
function Client.sessionStart(): ()
	Client.track(Events.session_start)
end

function Client.tutorialStart(): ()
	Client.track(Events.tutorial_start)
end

function Client.tutorialStep(step: number): ()
	Client.track(Events.tutorial_step, { step = step })
end

function Client.tutorialAbandon(step: number): ()
	Client.track(Events.tutorial_abandon, { step = step })
end

function Client.firstThrow(): ()
	Client.track(Events.first_throw)
end

function Client.firstReward(): ()
	Client.track(Events.first_reward)
end

function Client.trackError(scope: string, err: string): ()
	Client.track(Events.client_error, { scope = scope, error = string.sub(tostring(err), 1, 512) })
end

--------------------------------------------------------------------
-- Test hooks (Lune)
--------------------------------------------------------------------

function Client.__setServices(services: { [string]: any }?): ()
	injected = services
	remote = nil
end

function Client.__reset(): ()
	initialized = false
	config = nil
	remote = nil
end

return Client
