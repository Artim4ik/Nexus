--!strict
-- Lune test: event registry + untrusted-payload validation.
-- Run: lune run tests/events.test.luau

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

print("== events registry ==")

check("canonical tutorial_step registered", Events.isRegistered(Events.tutorial_step))
-- Taxonomy: 14 canonical funnel events (spec §6) + 13 deep player-action
-- events (full activity taxonomy) = 27 registered before any custom event.
check("all 14 funnel canonical events registered", Events.isRegistered("session_start") and Events.isRegistered("tutorial_start") and Events.isRegistered("tutorial_step") and Events.isRegistered("tutorial_abandon") and Events.isRegistered("tutorial_complete") and Events.isRegistered("training_start") and Events.isRegistered("first_throw") and Events.isRegistered("first_reward") and Events.isRegistered("upgrade_interact") and Events.isRegistered("world_transition") and Events.isRegistered("rebirth") and Events.isRegistered("purchase_interact") and Events.isRegistered("client_error") and Events.isRegistered("server_error"))
check("deep-action events registered", Events.isRegistered("ui_click") and Events.isRegistered("input_action") and Events.isRegistered("zone_enter") and Events.isRegistered("distance_milestone") and Events.isRegistered("friend_invite") and Events.isRegistered("thumbnail_click") and Events.isRegistered("mechanic_use") and Events.isRegistered("world_visit") and Events.isRegistered("donate_prompt") and Events.isRegistered("purchase_complete") and Events.isRegistered("session_heartbeat") and Events.isRegistered("idle_timeout") and Events.isRegistered("social_open"))
check("27 canonical events total (14 funnel + 13 deep-action)", #Events.all() == 27)
check("tutorial_step flagged as step event", Events.get(Events.tutorial_step).tutorialStep == true)
check("session_start not a step event", Events.get(Events.session_start).tutorialStep == false)

local ok, err = Events.register("boss_defeated", "Boss defeated")
check("custom registration works", ok and Events.isRegistered("boss_defeated"))

ok, err = Events.register("boss_defeated")
check("duplicate registration rejected", not ok and err ~= nil)

ok, err = Events.register("BadName")
check("CamelCase rejected", not ok)

ok, err = Events.register("x")
check("too-short name rejected", not ok)

ok, err = Events.register(("a"):rep(65, "a"))
check("too-long name rejected", not ok)

check("list grows to 28 after custom (27 canonical + 1)", #Events.all() == 28)

print("== validate (untrusted payload) ==")

local okV, data = Events.validate(Events.tutorial_step, { step = 4 })
check("valid payload passes", okV and data.step == 4)

okV, data = Events.validate("nope_event", {})
check("unknown event rejected", not okV)

okV, data = Events.validate(Events.session_start, "not-a-table")
check("non-table data rejected", not okV)

okV, data = Events.validate(Events.session_start, nil)
check("nil data → empty table", okV and data ~= nil and #{} == 0)

local big: { [string]: any } = {}
for i = 1, 17 do
	big[("k%d"):format(i)] = i
end
okV, data = Events.validate(Events.session_start, big)
check(">16 keys rejected", not okV)

okV, data = Events.validate(Events.client_error, { error = ("x"):rep(600, "x") })
check("long strings truncated to 512", okV and #(data.error :: string) == 512)

okV, data = Events.validate(Events.session_start, { nested = { 1, 2 } })
check("nested tables rejected", not okV)

okV, data = Events.validate(Events.session_start, { n = 0 / 0 })
check("NaN normalized to 0", okV and data.n == 0)

okV, data = Events.validate(Events.session_start, { b = true, n = 5, s = "ok" })
check("scalar types pass through", okV and data.b == true and data.n == 5 and data.s == "ok")

if failed > 0 then
	error(("events.test: %d check(s) failed"):format(failed))
end
print(("events.test: all %d checks passed"):format(passed))
