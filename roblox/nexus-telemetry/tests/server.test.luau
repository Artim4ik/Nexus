--!strict
-- Lune test: server relay — RemoteEvent ingestion, rate limiting, identity
-- stamping, batching, retry-on-failure with buffer restoration.
-- Run: lune run tests/server.test.luau

local Server = require("../src/server")
local Events = require("../src/events")

local passed = 0
local failed = 0
local function check(label: string, condition: boolean)
	if condition then
		passed += 1
		print(("  ok  %s"):format(label))
	else
		failed += 1
		print(("FAIL  %s"):format(label))
	end
end

--------------------------------------------------------------------
-- Fake services
--------------------------------------------------------------------

type Posted = { body: string }

local posted: { Posted } = {}
local nextSuccess = true

local postedBodies: { any } = {}
local fakeHttp = {
	GenerateGUID = function(_self: any, _wrap: any): string
		return "guid-1234"
	end,
	JSONEncode = function(_self: any, value: any): string
		-- minimal encoder good enough for assertions
		local parts: { string } = {}
		table.insert(parts, '{"schema":' .. tostring(value.schema))
		table.insert(parts, ',"gameId":"' .. value.gameId .. '"')
		table.insert(parts, ',"clientVersion":"' .. value.clientVersion .. '"')
		table.insert(parts, ',"events":[')
		for i, ev in value.events do
			if i > 1 then
				table.insert(parts, ",")
			end
			table.insert(
				parts,
				('{"seq":%d,"name":"%s","ts":%d,"playerId":"%s","sessionId":"%s"}'):format(
					ev.seq,
					ev.name,
					ev.ts,
					ev.playerId,
					ev.sessionId
				)
			)
		end
		table.insert(parts, "]}")
		return table.concat(parts)
	end,
	RequestAsync = function(_self: any, request: any): any
		table.insert(postedBodies, request)
		return { Success = nextSuccess, StatusCode = if nextSuccess then 200 else 500 }
	end,
}

local onServerEventHandler: any = nil
local fakeRemote = {
	OnServerEvent = {
		Connect = function(_self: any, callback: any)
			onServerEventHandler = callback
		end,
	},
	FireServer = function() end,
}
local fakeReplicatedStorage = {
	FindFirstChild = function(_self: any, name: any)
		if name == "NexusTelemetryEvent" then
			return fakeRemote
		end
		return nil
	end,
	WaitForChild = function(_self: any, _name: any)
		return fakeRemote
	end,
}

Server.__setServices({
	HttpService = fakeHttp,
	ReplicatedStorage = fakeReplicatedStorage,
})

local player = { UserId = 4242 }
Events.register("boss_defeated") -- ensure a custom event is relayed too

--------------------------------------------------------------------

print("== server relay ==")

Server.init({
	ingestUrl = "http://hub.test/api/telemetry/batch",
	ingestKey = "test-key",
	gameId = "universe-1",
	batchSize = 1000,
	flushIntervalSeconds = 0, -- no loop
	rateLimit = { capacity = 3, refillPerSecond = 0 },
	startLoop = false,
})

check("remote handler bound", onServerEventHandler ~= nil)

onServerEventHandler(player, Events.tutorial_step, { step = 4 })
onServerEventHandler(player, "unknown_event_xyz", {})
onServerEventHandler(player, Events.first_throw, nil)
onServerEventHandler(player, Events.first_reward, {})

local state = Server.__state()
check("3 valid events buffered (unknown dropped)", state.buffered == 3)
check("identity stamped from Player.UserId", state.buffer[1].playerId == "4242")
check("seq increments per player", state.buffer[1].seq == 1 and state.buffer[2].seq == 2)
check("session stamped server-side", state.buffer[1].sessionId == "guid-1234")
check("data passed through", state.buffer[1].data.step == 4)
check("nil data → {}", state.buffer[2].data ~= nil and next(state.buffer[2].data) == nil)

-- rate limit: capacity 3, refill 0 → 4th event dropped
onServerEventHandler(player, Events.first_throw, {})
state = Server.__state()
check("4th event dropped by rate limiter", state.buffered == 3)

-- successful flush
nextSuccess = true
postedBodies = {}
local okFlush = Server.flushNow()
state = Server.__state()
check("flush posts and empties buffer", okFlush and state.buffered == 0)
check("request carries ingest key header", postedBodies[1].Headers["x-nexus-ingest-key"] == "test-key")
check(
	"wire format has schema/gameId",
	string.find(postedBodies[1].Body, '"schema":1', 1, true) ~= nil
		and string.find(postedBodies[1].Body, "universe-1", 1, true) ~= nil
)

-- failed flush keeps events for retry (fresh player: the earlier player's
-- token bucket is drained at refillPerSecond = 0 by design)
local player2 = { UserId = 777 }
onServerEventHandler(player2, Events.rebirth, {})
nextSuccess = false
postedBodies = {}
local okFail = Server.flushNow()
state = Server.__state()
check("failed flush returns false", not okFail)
check("failed flush restores buffer", state.buffered == 1)

-- retry succeeds later
nextSuccess = true
local okRetry = Server.flushNow()
check("retry after recovery succeeds", okRetry and Server.__state().buffered == 0)

-- server-identity events
Server.trackServer(Events.server_error and "server_error" or "server_error", { scope = "test" })
check("trackServer buffers with server identity", Server.__state().buffer[1].playerId == "server")

Server.__reset()
Server.__setServices(nil)

if failed > 0 then
	error(("server.test: %d check(s) failed"):format(failed))
end
print(("server.test: all %d checks passed"):format(passed))
