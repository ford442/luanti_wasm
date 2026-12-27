-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Expeditions: reasons to explore the themed maps. A first visit to a map is a
-- discovery, written into a journal; each map can offer objectives; completing
-- them unlocks cosmetic rewards; and the journal's atlas travels back to any
-- map already discovered (journal.lua).
--
-- Progress belongs to the player (player meta), so the guests of a room each
-- have their own. "Free roam" turns all of it off for one player, or for
-- every new one with the lw_expedition_free_roam setting.
--
-- There is no globalstep here: positions come from lw_maps' watcher, looked at
-- no more than once a second per player, and everything else is an event.

lw_expedition = {}

local META = "lw_expedition:progress"
local CHECK_INTERVAL = 1.0
local TITLE_TIME = 5
local DEFAULT_RADIUS = 2.5

lw_expedition.objectives = {}   -- id -> objective
lw_expedition.by_map = {}       -- map id -> list of objectives
lw_expedition.list = {}         -- objectives in registration order

local interact_at = {}          -- "x,y,z" -> objective
local interact_nodes = {}       -- node names to wrap once mods have loaded

local cache = {}                -- player name -> progress
local waited = {}               -- player name -> seconds since the last check
local runs = {}                 -- player name -> {objective id -> run}
local run_huds = {}             -- player name -> HUD id
local titles = {}               -- player name -> {ids, token}

local TYPES = {reach = true, interact = true, collect = true, timed_run = true,
	photo = true}

-- Photo mode (lw_photo), if the game has it.
local photos = rawget(_G, "lw_photo")

local function key(pos)
	return math.floor(pos.x) .. "," .. math.floor(pos.y) .. "," .. math.floor(pos.z)
end

--------------------------------------------------------------------------
-- Registration
--------------------------------------------------------------------------

function lw_expedition.register(map_id, def)
	local map = assert(lw_maps.by_id[map_id],
		"lw_expedition.register: no map called " .. tostring(map_id))
	for _, objective in ipairs(def.objectives or {}) do
		local id = objective.id
		assert(id and objective.title, "lw_expedition: an objective needs id and title")
		assert(not lw_expedition.objectives[id], "lw_expedition: duplicate objective " .. id)
		assert(TYPES[objective.type],
			"lw_expedition: unknown objective type " .. tostring(objective.type))
		objective.map = map_id
		objective.hint = objective.hint or ""
		objective.radius = objective.radius or DEFAULT_RADIUS

		if objective.type == "reach" or objective.type == "photo" then
			objective.pos = lw_maps.to_world(map, assert(objective.at, id))
		elseif objective.type == "interact" then
			objective.pos = lw_maps.to_world(map, assert(objective.at, id))
			assert(objective.node, id)
			interact_at[key(objective.pos)] = objective
			interact_nodes[objective.node] = true
		elseif objective.type == "collect" then
			assert((objective.points == nil) ~= (objective.dig == nil),
				"lw_expedition: collect needs points or dig, not both: " .. id)
			objective.parts = {}
			for index, point in ipairs(objective.points or {}) do
				objective.parts[index] = lw_maps.to_world(map, point)
			end
			for index, node in ipairs(objective.dig or {}) do
				objective.parts[index] = node
			end
			assert(#objective.parts > 0, id)
		else
			objective.start_pos = lw_maps.to_world(map, assert(objective.start, id))
			objective.finish_pos = lw_maps.to_world(map, assert(objective.finish, id))
			assert(type(objective.limit) == "number", id)
		end

		lw_expedition.objectives[id] = objective
		lw_expedition.by_map[map_id] = lw_expedition.by_map[map_id] or {}
		table.insert(lw_expedition.by_map[map_id], objective)
		table.insert(lw_expedition.list, objective)
	end
end

--------------------------------------------------------------------------
-- Progress
--------------------------------------------------------------------------

local function load_progress(player)
	local raw = player:get_meta():get_string(META)
	local data = raw ~= "" and core.parse_json(raw) or nil
	if type(data) ~= "table" then
		data = {}
	end
	for _, field in ipairs({"discovered", "done", "parts"}) do
		if type(data[field]) ~= "table" then
			data[field] = {}
		end
	end
	return data
end

function lw_expedition.progress(player)
	local name = player:get_player_name()
	cache[name] = cache[name] or load_progress(player)
	return cache[name]
end

function lw_expedition.save(player)
	local data = lw_expedition.progress(player)
	-- write_json turns an empty table into null, so only what has something.
	local out = {v = 1, free = data.free, trail = data.trail, lantern = data.lantern}
	for _, field in ipairs({"discovered", "done", "parts"}) do
		if next(data[field]) then
			out[field] = data[field]
		end
	end
	player:get_meta():set_string(META, core.write_json(out))
end

function lw_expedition.count_done(data)
	local count = 0
	for id in pairs(data.done) do
		if lw_expedition.objectives[id] then
			count = count + 1
		end
	end
	return count
end

-- A photo objective is only there for a client that can take photos (or once
-- it is done); no reward needs one, so nobody misses out without.
function lw_expedition.is_offered(name, data, objective)
	return objective.type ~= "photo" or data.done[objective.id] == true
		or (photos ~= nil and photos.has_camera(name))
end

-- The player's objectives, on one map or on all of them.
function lw_expedition.offered(player, map_id)
	local name = player:get_player_name()
	local data = lw_expedition.progress(player)
	local list = {}
	local all = lw_expedition.list
	if map_id then
		all = lw_expedition.by_map[map_id] or {}
	end
	for _, objective in ipairs(all) do
		if lw_expedition.is_offered(name, data, objective) then
			list[#list + 1] = objective
		end
	end
	return list
end

function lw_expedition.is_free(player)
	local free = lw_expedition.progress(player).free
	if free == nil then
		return core.settings:get_bool("lw_expedition_free_roam", false)
	end
	return free
end

--------------------------------------------------------------------------
-- What the visitor sees
--------------------------------------------------------------------------

local function chat(player, text)
	core.chat_send_player(player:get_player_name(), text)
end

local function clear_title(player)
	local name = player:get_player_name()
	for _, id in ipairs(titles[name] and titles[name].ids or {}) do
		player:hud_remove(id)
	end
	titles[name] = nil
end

local function show_title(player, title, subtitle)
	clear_title(player)
	local name = player:get_player_name()
	local function line(y, text, color, size, style)
		return player:hud_add({
			type = "text",
			position = {x = 0.5, y = y},
			alignment = {x = 0, y = 0},
			text = text,
			number = color,
			size = {x = size, y = size},
			style = style,
			z_index = 200,
		})
	end
	local token = {}
	titles[name] = {token = token, ids = {
		line(0.2, title, 0xFFE9A8, 2, 1),
		line(0.27, subtitle, 0xFFFFFF, 1, 0),
	}}
	core.after(TITLE_TIME, function()
		local still_here = core.get_player_by_name(name)
		if still_here and titles[name] and titles[name].token == token then
			clear_title(still_here)
		end
	end)
end

local function set_run_hud(player, text)
	local name = player:get_player_name()
	if not text then
		if run_huds[name] then
			player:hud_remove(run_huds[name])
			run_huds[name] = nil
		end
	elseif run_huds[name] then
		player:hud_change(run_huds[name], "text", text)
	else
		run_huds[name] = player:hud_add({
			type = "text",
			position = {x = 0.5, y = 0.08},
			alignment = {x = 0, y = 0},
			text = text,
			number = 0x7FF0FF,
			size = {x = 2, y = 2},
			z_index = 190,
		})
	end
end

local function sparkle(player)
	core.add_particlespawner({
		amount = 40, time = 0.3,
		minpos = vector.offset(player:get_pos(), -1, 0.5, -1),
		maxpos = vector.offset(player:get_pos(), 1, 2, 1),
		minvel = {x = -1, y = 1, z = -1},
		maxvel = {x = 1, y = 3, z = 1},
		minexptime = 0.6, maxexptime = 1.4,
		minsize = 0.2, maxsize = 0.5,
		texture = "lw_lamp.png^[multiply:#ffe070",
		glow = 14,
		playername = player:get_player_name(),
	})
end

--------------------------------------------------------------------------
-- Discovery and completion
--------------------------------------------------------------------------

local function discover(player, data, map)
	data.discovered[map.id] = true
	lw_expedition.save(player)
	show_title(player, map.title, "Discovered — added to your journal (/journal)")
	chat(player, "Discovered " .. map.title .. ".")
	for _, objective in ipairs(lw_expedition.offered(player, map.id)) do
		if not data.done[objective.id] then
			chat(player, "  Objective: " .. objective.title .. " — " .. objective.hint)
		end
	end
end

function lw_expedition.complete(player, objective)
	local data = lw_expedition.progress(player)
	if data.done[objective.id] then
		return
	end
	local before = lw_expedition.count_done(data)
	data.done[objective.id] = true
	data.parts[objective.id] = nil
	local after = before + 1
	local earned = {}
	for _, reward in ipairs(lw_expedition.rewards) do
		if reward.need > before and reward.need <= after then
			earned[#earned + 1] = reward
			-- A first trail or lantern goes straight on; "off" stays off.
			if reward.kind ~= "paint" and not data[reward.kind] then
				data[reward.kind] = reward.id
			end
		end
	end
	lw_expedition.save(player)
	show_title(player, "Objective complete", objective.title)
	chat(player, ("Objective complete: %s (%d/%d)"):format(objective.title,
		after, #lw_expedition.offered(player)))
	sparkle(player)
	for _, reward in ipairs(earned) do
		chat(player, "Reward unlocked: " .. reward.title ..
			(reward.kind == "paint" and " (in the Paint Tool's colours)" or " (/journal)"))
	end
	if #earned > 0 then
		lw_expedition.apply_cosmetics(player)
	end
end

-- One part of a collect objective.
local function collect(player, data, objective, index)
	local got = data.parts[objective.id] or {}
	local slot = tostring(index)
	if got[slot] then
		return
	end
	got[slot] = true
	data.parts[objective.id] = got
	local count = lw_expedition.collected(data, objective)
	if count >= #objective.parts then
		lw_expedition.complete(player, objective)
		return
	end
	lw_expedition.save(player)
	chat(player, ("%s: %d/%d"):format(objective.title, count, #objective.parts))
end

function lw_expedition.collected(data, objective)
	local count = 0
	for _ in pairs(data.parts[objective.id] or {}) do
		count = count + 1
	end
	return count
end

--------------------------------------------------------------------------
-- Position
--------------------------------------------------------------------------

-- Is a player at `pos` standing in (or right by) the node `cell`?
local function near(pos, cell, radius)
	local dx, dz = pos.x - cell.x, pos.z - cell.z
	return dx * dx + dz * dz <= radius * radius
		and math.abs(pos.y - (cell.y - 0.5)) <= 1.5
end

local function cancel_runs(player)
	runs[player:get_player_name()] = nil
	set_run_hud(player, nil)
end

-- A run's clock is held at zero while the visitor is at the start, so it
-- begins when they leave it.
local function timed_run(player, objective, pos, dtime)
	local name = player:get_player_name()
	runs[name] = runs[name] or {}
	local run = runs[name][objective.id]
	if near(pos, objective.start_pos, objective.radius) then
		if not run then
			chat(player, ("%s: the clock starts as you leave. %d seconds."):format(
				objective.title, objective.limit))
		end
		runs[name][objective.id] = {time = 0}
		set_run_hud(player, ("%s: %d s"):format(objective.title, objective.limit))
		return
	end
	if not run then
		return
	end
	run.time = run.time + dtime
	if near(pos, objective.finish_pos, objective.radius) then
		runs[name][objective.id] = nil
		set_run_hud(player, nil)
		if run.time <= objective.limit then
			chat(player, ("%s: %d seconds!"):format(objective.title, math.ceil(run.time)))
			lw_expedition.complete(player, objective)
		else
			chat(player, objective.title .. ": too slow. Try again from the start.")
		end
	elseif run.time > objective.limit then
		runs[name][objective.id] = nil
		set_run_hud(player, nil)
		chat(player, objective.title .. ": out of time. Try again from the start.")
	else
		set_run_hud(player, ("%s: %d s"):format(objective.title,
			math.ceil(objective.limit - run.time)))
	end
end

-- What one look at a player's position can settle.
function lw_expedition.check(player, map, pos, dtime)
	if lw_expedition.is_free(player) then
		return
	end
	local name = player:get_player_name()
	if runs[name] and next(runs[name]) then
		local id = next(runs[name])
		if not map or lw_expedition.objectives[id].map ~= map.id then
			cancel_runs(player)
		end
	end
	if not map then
		return
	end
	local data = lw_expedition.progress(player)
	if not data.discovered[map.id] then
		discover(player, data, map)
	end
	for _, objective in ipairs(lw_expedition.by_map[map.id] or {}) do
		if not data.done[objective.id] then
			if objective.type == "reach" then
				if near(pos, objective.pos, objective.radius) then
					lw_expedition.complete(player, objective)
				end
			elseif objective.type == "collect" and objective.points then
				for index, point in ipairs(objective.parts) do
					if near(pos, point, objective.radius) then
						collect(player, data, objective, index)
					end
				end
			elseif objective.type == "timed_run" then
				timed_run(player, objective, pos, dtime)
			end
		end
	end
end

lw_maps.register_on_player_location(function(player, map, pos, dtime)
	local name = player:get_player_name()
	local since = (waited[name] or CHECK_INTERVAL) + dtime
	-- A little short of the interval, so two half-second ticks make a second.
	if since < CHECK_INTERVAL - 0.01 then
		waited[name] = since
		return
	end
	waited[name] = 0
	lw_expedition.check(player, map, pos, since)
end)

--------------------------------------------------------------------------
-- Events
--------------------------------------------------------------------------

function lw_expedition.interact(pos, player)
	if not (player and player.is_player and player:is_player()) then
		return
	end
	local objective = interact_at[key(pos)]
	if not objective or core.get_node(pos).name ~= objective.node
			or lw_expedition.is_free(player) then
		return
	end
	lw_expedition.complete(player, objective)
end

-- A tool with its own on_use swallows the punch, and the starter hotbar is
-- all such tools, so using one on the node counts as touching it too.
local function wrap_tools()
	local wrapped = {}
	for name, def in pairs(core.registered_items) do
		if def.on_use then
			wrapped[name] = def.on_use
		end
	end
	for name, use in pairs(wrapped) do
		core.override_item(name, {on_use = function(stack, user, pointed)
			if pointed and pointed.type == "node" then
				lw_expedition.interact(pointed.under, user)
			end
			return use(stack, user, pointed)
		end})
	end
end

-- Wrapped rather than core.register_on_punchnode: a node with its own
-- on_punch (the serpent's console) never reaches the global callbacks.
core.register_on_mods_loaded(function()
	wrap_tools()
	for node in pairs(interact_nodes) do
		local def = assert(core.registered_nodes[node],
			"lw_expedition: no node called " .. node)
		local punch, rightclick = def.on_punch, def.on_rightclick
		local override = {
			on_punch = function(pos, at_node, puncher, pointed)
				lw_expedition.interact(pos, puncher)
				if punch then
					return punch(pos, at_node, puncher, pointed)
				end
			end,
		}
		-- Only nodes that already answer a right click: adding one would stop
		-- visitors building against every other block of this kind.
		if rightclick then
			override.on_rightclick = function(pos, at_node, clicker, stack, pointed)
				lw_expedition.interact(pos, clicker)
				return rightclick(pos, at_node, clicker, stack, pointed)
			end
		end
		core.override_item(node, override)
	end
end)

core.register_on_dignode(function(pos, node, digger)
	if not (digger and digger.is_player and digger:is_player()) then
		return
	end
	local map = lw_maps.at(pos)
	if not map or lw_expedition.is_free(digger) then
		return
	end
	local data = lw_expedition.progress(digger)
	for _, objective in ipairs(lw_expedition.by_map[map.id] or {}) do
		if objective.dig and not data.done[objective.id] then
			for index, name in ipairs(objective.parts) do
				if name == node.name then
					collect(digger, data, objective, index)
				end
			end
		end
	end
end)

if photos then
	photos.register_on_photo(function(player, map)
		if not map or lw_expedition.is_free(player) then
			return
		end
		local data = lw_expedition.progress(player)
		local pos = player:get_pos()
		for _, objective in ipairs(lw_expedition.by_map[map.id] or {}) do
			if objective.type == "photo" and not data.done[objective.id]
					and near(pos, objective.pos, objective.radius) then
				lw_expedition.complete(player, objective)
			end
		end
	end)
end

--------------------------------------------------------------------------
-- Free roam, join and leave
--------------------------------------------------------------------------

function lw_expedition.set_free(player, free)
	lw_expedition.progress(player).free = free and true or false
	lw_expedition.save(player)
	if free then
		cancel_runs(player)
		clear_title(player)
	end
	lw_expedition.apply_cosmetics(player)
end

core.register_on_joinplayer(function(player)
	local name = player:get_player_name()
	cache[name] = nil
	-- After the client has the player object the spawners attach to.
	core.after(2, function()
		local still_here = core.get_player_by_name(name)
		if still_here then
			lw_expedition.apply_cosmetics(still_here)
		end
	end)
end)

core.register_on_leaveplayer(function(player)
	local name = player:get_player_name()
	lw_expedition.stop_cosmetics(name)
	cache[name] = nil
	waited[name] = nil
	runs[name] = nil
	run_huds[name] = nil
	titles[name] = nil
end)

local MODPATH = core.get_modpath("lw_expedition")
dofile(MODPATH .. "/rewards.lua")
dofile(MODPATH .. "/objectives.lua")
dofile(MODPATH .. "/journal.lua")
