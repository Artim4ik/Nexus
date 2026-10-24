--!strict
-- Lune test: client sender — AnalyticsService mirror + RemoteEvent relay,
-- unknown events dropped locally.
-- Run: lune run tests/client.test.luau

local Client = require("../src/client")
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

local mirrored: { string } = {}
local fired: { { any } } = {}

local fakeRemote = {
	OnServerEvent = { Connect = function() end },
	FireServer = function(_self: any, name: any, data: any)
		table.insert(fired, { name, data })
	end,
}
local fakeReplicatedStorage = {
	FindFirstChild = function(_self: any, _name: any)
		return fakeRemote
	end,
	WaitForChild = function(_self: any, _name: any, _t: any)
		return fakeRemote
	end,
}

Client.__setServices({
	ReplicatedStorage = fakeReplicatedStorage,
	AnalyticsService = {
		LogCustomEvent = function(_self: any, name: any, _v: any)
			table.insert(mirrored, name)
		end,
	},
})

print("== client sender ==")

Client.init({ useRobloxAnalytics = true })

Client.sessionStart()
Client.tutorialStart()
Client.tutorialStep(4)
Client.tutorialAbandon(4)
Client.firstThrow()
Client.firstReward()
Client.track("nope_unknown", {})

check("6 canonical events fired to relay", #fired == 6)
check("unknown event dropped before wire", not (#fired == 7))
check("analytics mirror saw 6 events", #mirrored == 6)
check("mirror names match", mirrored[1] == Events.session_start and mirrored[3] == Events.tutorial_step)
check("tutorial step payload carried", fired[3][2].step == 4)
check("nil-data events send {}", fired[1][2] ~= nil and next(fired[1][2]) == nil)

-- analytics disabled mode
Client.__reset()
Client.__setServices({
	ReplicatedStorage = fakeReplicatedStorage,
	AnalyticsService = {
		LogCustomEvent = function()
			table.insert(mirrored, "should-not-happen")
		end,
	},
})
fired = {}
Client.init({ useRobloxAnalytics = false })
Client.sessionStart()
check("analytics mirror disabled", #mirrored == 6 and #fired == 1)

Client.__reset()
Client.__setServices(nil)

if failed > 0 then
	error(("client.test: %d check(s) failed"):format(failed))
end
print(("client.test: all %d checks passed"):format(passed))
