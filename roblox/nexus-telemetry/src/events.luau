--!strict
--[[
	NexusTelemetry.Events — event registry.

	The canonical onboarding/funnel event set from the NEXUS spec. Projects can
	register additional custom events at startup; names must stay snake_case
	so they validate against the hub's ingest schema (@nexus/shared telemetry.ts).

	Pure module: no Roblox services, fully testable outside Studio (Lune).
]]

export type EventDef = {
	name: string,
	-- Optional human label for dashboards.
	label: string?,
	-- Set for events that carry the tutorial step index in data.step.
	tutorialStep: boolean?,
}

local CANONICAL: { { string } } = {
	{ "session_start" },
	{ "tutorial_start" },
	{ "tutorial_step", nil, true },
	{ "tutorial_abandon", nil, true },
	{ "tutorial_complete" },
	{ "training_start" },
	{ "first_throw" },
	{ "first_reward" },
	{ "upgrade_interact" },
	{ "world_transition" },
	{ "rebirth" },
	{ "purchase_interact" },
	{ "client_error" },
	{ "server_error" },

	-- Deep player-action tracking (full activity taxonomy)
	{ "ui_click" }, -- every button press: data = {element, screen}
	{ "input_action" }, -- notable key/gamepad/touch actions: data = {action}
	{ "zone_enter" }, -- map zone reached: data = {zone, method}
	{ "distance_milestone" }, -- walked N meters: data = {meters}
	{ "friend_invite" }, -- invited a friend: data = {context}
	{ "thumbnail_click" }, -- CTA/thumbnail clicked (store/portal cards)
	{ "mechanic_use" }, -- any game mechanic touched: data = {mechanic, count}
	{ "world_visit" }, -- entered a world: data = {world, visitNumber}
	{ "donate_prompt" }, -- donation UI shown/interacted: data = {sku, phase}
	{ "purchase_complete" }, -- completed purchase: data = {sku, robux}
	{ "session_heartbeat" }, -- periodic time-in-game ping: data = {minutes}
	{ "idle_timeout" }, -- went AFK / kicked for idle
	{ "social_open" }, -- opened friends/social panel
}

local Events = {}

local registry: { [string]: EventDef } = {}

local NAME_PATTERN = "^%a[%w_]*$"
local NAME_LOWER_PATTERN = "^[%l%d_]+$"

local function makeDef(name: string, label: string?, tutorialStep: boolean?): EventDef
	return {
		name = name,
		label = label,
		tutorialStep = if tutorialStep == nil then false else tutorialStep,
	}
end

for _, entry in CANONICAL do
	local name = entry[1] :: string
	registry[name] = makeDef(name, entry[2] :: string?, entry[3] :: boolean?)
end

-- Re-export the canonical names as constants for typo-safe call sites.
Events.session_start = "session_start"
Events.tutorial_start = "tutorial_start"
Events.tutorial_step = "tutorial_step"
Events.tutorial_abandon = "tutorial_abandon"
Events.tutorial_complete = "tutorial_complete"
Events.training_start = "training_start"
Events.first_throw = "first_throw"
Events.first_reward = "first_reward"
Events.upgrade_interact = "upgrade_interact"
Events.world_transition = "world_transition"
Events.rebirth = "rebirth"
Events.purchase_interact = "purchase_interact"
Events.client_error = "client_error"
Events.server_error = "server_error"

--- Register a project-specific event. snake_case, 2–64 chars.
--- Returns ok (boolean); on failure returns false + reason (never throws).
function Events.register(name: string, label: string?): (boolean, string?)
	if type(name) ~= "string" then
		return false, "event name must be a string"
	end
	if #name < 2 or #name > 64 then
		return false, ("event name length must be 2-64 (got %d)"):format(#name)
	end
	if not name:match(NAME_LOWER_PATTERN) or not name:match(NAME_PATTERN) then
		return false, ("event name must be snake_case (got %q)"):format(name)
	end
	if registry[name] ~= nil then
		return false, ("event %q is already registered"):format(name)
	end
	registry[name] = makeDef(name, label, false)
	return true, nil
end

function Events.isRegistered(name: string): boolean
	return registry[name] ~= nil
end

function Events.get(name: string): EventDef?
	return registry[name]
end

function Events.all(): { EventDef }
	local out: { EventDef } = {}
	for _, def in registry do
		table.insert(out, def)
	end
	table.sort(out, function(a, b)
		return a.name < b.name
	end)
	return out
end

--- Validate an event name + payload coming from an untrusted client.
--- Returns ok, sanitizedData or reason. Enforces the same constraints as the
--- hub ingest (data is a flat table, ≤16 keys, strings ≤512 chars).
function Events.validate(name: string, data: any): (boolean, any)
	if type(name) ~= "string" or registry[name] == nil then
		return false, ("unknown event %q"):format(tostring(name))
	end
	if data == nil then
		return true, {}
	end
	if type(data) ~= "table" then
		return false, "data must be a table or nil"
	end
	local count = 0
	local sanitized: { [string]: any } = {}
	for key, value in data do
		count += 1
		if count > 16 then
			return false, "data exceeds 16 keys"
		end
		if type(key) ~= "string" or #key > 64 then
			return false, "data keys must be strings of ≤64 chars"
		end
		local t = typeof(value)
		if t == "string" then
			local s = value :: string
			if #s > 512 then
				s = s:sub(1, 512)
			end
			sanitized[key] = s
		elseif t == "number" or t == "boolean" then
			if t == "number" then
				local n = value :: number
				if n ~= n or n == math.huge or n == -math.huge then
					-- NaN/inf are not JSON-safe; clamp to 0
					sanitized[key] = 0
				else
					sanitized[key] = n
				end
			else
				sanitized[key] = value
			end
		else
			return false, ("data.%s has unsupported type %s"):format(key, t)
		end
	end
	return true, sanitized
end

return Events
