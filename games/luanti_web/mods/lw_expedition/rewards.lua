-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Cosmetic rewards, unlocked by how many objectives a visitor has completed.
-- Everything here is new: nothing the game already offers is held back.

local storage_key = "lw_expedition"

lw_expedition.rewards = {
	{id = "gold", kind = "trail", need = 2, title = "Gold dust trail",
		colors = {"#ffd84a"}},
	{id = "amber", kind = "lantern", need = 3, title = "Amber lantern",
		colors = {"#ffb040"}},
	{id = "sea", kind = "paint", need = 5, title = "Teal and coral paint",
		paint = {{"teal", "Teal", "#1f9e96"}, {"coral", "Coral", "#ff7a66"}}},
	{id = "aurora", kind = "trail", need = 7, title = "Aurora trail",
		colors = {"#60ffd0", "#90a0ff"}},
	{id = "violet", kind = "lantern", need = 9, title = "Violet lantern",
		colors = {"#c080ff"}},
	{id = "night", kind = "paint", need = 11, title = "Indigo and mint paint",
		paint = {{"indigo", "Indigo", "#3b2f8f"}, {"mint", "Mint", "#9af0c0"}}},
	{id = "rainbow", kind = "trail", need = 13, title = "Rainbow trail",
		colors = {"#ff5a5a", "#ffd840", "#50e070", "#50a0ff"}},
}

local by_id = {}
for _, reward in ipairs(lw_expedition.rewards) do
	by_id[reward.id] = reward
	for _, paint in ipairs(reward.paint or {}) do
		core.register_node(storage_key .. ":wool_" .. paint[1], {
			description = paint[2] .. " Wool",
			tiles = {"lw_wool.png^[multiply:" .. paint[3]},
			is_ground_content = false,
			-- A reward, so the palette does not offer it to everybody.
			groups = {snappy = 2, oddly_breakable_by_hand = 3,
				not_in_creative_inventory = 1},
		})
	end
end

function lw_expedition.reward(id)
	return by_id[id]
end

-- The rewards `count` completed objectives have unlocked, of one kind or all.
function lw_expedition.unlocked(count, kind)
	local list = {}
	for _, reward in ipairs(lw_expedition.rewards) do
		if count >= reward.need and (not kind or reward.kind == kind) then
			list[#list + 1] = reward
		end
	end
	return list
end

local function paint_names(user)
	local player = user and user.get_player_name and user
	if not player then
		return {}
	end
	local data = lw_expedition.progress(player)
	if lw_expedition.is_free(player) then
		return {}
	end
	local names = {}
	for _, reward in ipairs(lw_expedition.unlocked(
			lw_expedition.count_done(data), "paint")) do
		for _, paint in ipairs(reward.paint) do
			names[#names + 1] = storage_key .. ":wool_" .. paint[1]
		end
	end
	return names
end

local tools = rawget(_G, "lw_tools")
if tools and tools.register_paint_provider then
	tools.register_paint_provider(paint_names)
end

--------------------------------------------------------------------------
-- Trails and lanterns
--------------------------------------------------------------------------

-- Both are particle spawners attached to the player, so they cost the server
-- nothing per step and are never saved.
local spawners = {}   -- player name -> list of spawner ids

local function stop(name)
	for _, id in ipairs(spawners[name] or {}) do
		core.delete_particlespawner(id)
	end
	spawners[name] = nil
end

local function trail(player, color, amount)
	return core.add_particlespawner({
		amount = amount, time = 0, attached = player,
		minpos = {x = -0.25, y = 0.1, z = -0.55},
		maxpos = {x = 0.25, y = 0.6, z = -0.3},
		minvel = {x = -0.1, y = 0.1, z = -0.1},
		maxvel = {x = 0.1, y = 0.4, z = 0.1},
		minexptime = 0.6, maxexptime = 1.2,
		minsize = 0.3, maxsize = 0.6,
		texture = "lw_lamp.png^[multiply:" .. color,
		glow = 12,
	})
end

-- A glow held out to the visitor's left, where a lantern would be.
local function lantern(player, color)
	return core.add_particlespawner({
		amount = 6, time = 0, attached = player,
		minpos = {x = -0.5, y = 1.1, z = 0.8},
		maxpos = {x = -0.5, y = 1.1, z = 0.8},
		minexptime = 0.3, maxexptime = 0.4,
		minsize = 1.6, maxsize = 1.9,
		texture = "lw_lamp.png^[multiply:" .. color,
		glow = 14,
	})
end

-- Puts the visitor's chosen trail and lantern on, or takes them off.
function lw_expedition.apply_cosmetics(player)
	local name = player:get_player_name()
	stop(name)
	if lw_expedition.is_free(player) then
		return
	end
	local data = lw_expedition.progress(player)
	local count = lw_expedition.count_done(data)
	local list = {}
	local worn = by_id[data.trail]
	if worn and worn.kind == "trail" and count >= worn.need then
		local amount = math.ceil(12 / #worn.colors)
		for _, color in ipairs(worn.colors) do
			list[#list + 1] = trail(player, color, amount)
		end
	end
	local held = by_id[data.lantern]
	if held and held.kind == "lantern" and count >= held.need then
		list[#list + 1] = lantern(player, held.colors[1])
	end
	spawners[name] = list
end

lw_expedition.stop_cosmetics = stop
