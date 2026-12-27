-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- The journal: an atlas of the islands, what there is to do on each, fast
-- travel to the ones already discovered, and the rewards' switches. Opened
-- with /journal or the button in the palette inventory (`i`).

local F = core.formspec_escape

local FORMNAME = "lw_expedition:journal"
-- The atlas' box inside the form, in formspec units.
local ATLAS = {x = 0.4, y = 1.1, w = 9.2, h = 7.4}
local MIN_ISLAND = 0.32
local UNDISCOVERED = "#4a4a56"

local selected = {}   -- player name -> map id

local function texture(color)
	return F("lw_wool.png^[multiply:" .. color)
end

-- World x, z to form x, y: north (+z) at the top, everything that is
-- registered inside the box, whatever maps a later pack adds.
local function projection()
	local x0, x1, z0, z1 = 0, 0, 0, 0
	for _, map in ipairs(lw_maps.maps) do
		x0, x1 = math.min(x0, map.min.x), math.max(x1, map.max.x)
		z0, z1 = math.min(z0, map.min.z), math.max(z1, map.max.z)
	end
	local scale = math.min(ATLAS.w / (x1 - x0), ATLAS.h / (z1 - z0))
	return function(x, z)
		return ATLAS.x + (x - x0) * scale, ATLAS.y + (z1 - z) * scale
	end, scale
end

local function map_progress(player, data, map)
	local done, total = 0, 0
	for _, objective in ipairs(lw_expedition.offered(player, map.id)) do
		total = total + 1
		if data.done[objective.id] then
			done = done + 1
		end
	end
	return done, total
end

local function atlas(player, data, out)
	local project, scale = projection()
	out[#out + 1] = ("box[%.2f,%.2f;%.2f,%.2f;#16314aff]"):format(
		ATLAS.x - 0.1, ATLAS.y - 0.1, ATLAS.w + 0.2, ATLAS.h + 0.2)
	-- The hub plaza the causeways leave from.
	local hx, hy = project(-9, 9)
	out[#out + 1] = ("box[%.2f,%.2f;%.2f,%.2f;#d8d0b8ff]"):format(hx, hy,
		math.max(18 * scale, MIN_ISLAND), math.max(18 * scale, MIN_ISLAND))
	for _, map in ipairs(lw_maps.maps) do
		local x, y = project(map.min.x, map.max.z)
		local w = math.max(map.size.x * scale, MIN_ISLAND)
		local h = math.max(map.size.z * scale, MIN_ISLAND)
		local known = data.discovered[map.id]
		local color = UNDISCOVERED
		if known then
			color = map.sky and map.sky.sky_color.day_horizon or "#5a9a48"
		end
		local done, total = map_progress(player, data, map)
		local label = ""
		if known and total > 0 and w >= 0.6 then
			label = done .. "/" .. total
		end
		local button = "lwx_map_" .. map.id
		out[#out + 1] = ("image_button[%.2f,%.2f;%.2f,%.2f;%s;%s;%s]"):format(
			x, y, w, h, texture(color), button, F(label))
		out[#out + 1] = ("tooltip[%s;%s]"):format(button,
			F(known and map.title or (map.title .. " (undiscovered)")))
	end
end

local function details(player, data, map)
	local known = data.discovered[map.id]
	local lines = {map.title}
	if not known then
		lines[#lines + 1] = "Not yet visited. Walk or fly there to discover it."
	else
		lines[#lines + 1] = map.blurb
	end
	for _, objective in ipairs(lw_expedition.offered(player, map.id)) do
		local done = data.done[objective.id]
		local text = (done and "[x] " or "[ ] ") .. objective.title
		if not done and known then
			if objective.type == "collect" then
				text = text .. (" (%d/%d)"):format(
					lw_expedition.collected(data, objective), #objective.parts)
			end
			text = text .. "\n    " .. objective.hint
		end
		lines[#lines + 1] = text
	end
	return table.concat(lines, "\n")
end

-- "Off" and each unlocked reward of a kind, and which is on.
local function choices(data, kind)
	local titles, ids, index = {"Off"}, {"off"}, 1
	for _, reward in ipairs(lw_expedition.unlocked(
			lw_expedition.count_done(data), kind)) do
		titles[#titles + 1] = reward.title
		ids[#ids + 1] = reward.id
		if data[kind] == reward.id then
			index = #ids
		end
	end
	return titles, ids, index
end

local function dropdown(data, kind, x, y, out)
	local titles, _, index = choices(data, kind)
	for i, title in ipairs(titles) do
		titles[i] = F(title)
	end
	out[#out + 1] = ("dropdown[%.2f,%.2f;3.4,0.7;lwx_%s;%s;%d]"):format(x, y, kind,
		table.concat(titles, ","), index)
end

function lw_expedition.journal_formspec(player)
	local name = player:get_player_name()
	local data = lw_expedition.progress(player)
	local free = lw_expedition.is_free(player)
	local out = {"formspec_version[6]"}
	if free then
		out[#out + 1] = "size[9,3]"
		out[#out + 1] = "label[0.5,0.6;" .. F("Free roam is on: no expeditions.") .. "]"
		out[#out + 1] = "checkbox[0.5,1.5;lwx_free;" ..
			F("Free roam (hide expeditions)") .. ";true]"
		out[#out + 1] = "button_exit[6.5,2;2,0.7;lwx_close;Close]"
		return table.concat(out)
	end

	-- Opens on the map the visitor stands on, else the first one they know.
	local map = lw_maps.by_id[selected[name]] or lw_maps.at(player:get_pos())
	if not map then
		for _, each in ipairs(lw_maps.maps) do
			if data.discovered[each.id] then
				map = each
				break
			end
		end
	end
	map = map or lw_maps.maps[1]
	selected[name] = map.id
	local found = 0
	for _, each in ipairs(lw_maps.maps) do
		if data.discovered[each.id] then
			found = found + 1
		end
	end

	out[#out + 1] = "size[17.6,11.4]"
	out[#out + 1] = "label[0.4,0.55;" .. F(("Expedition journal — %d/%d maps " ..
		"discovered, %d/%d objectives"):format(found, #lw_maps.maps,
		lw_expedition.count_done(data), #lw_expedition.offered(player))) .. "]"
	atlas(player, data, out)

	local rows, current = {}, 1
	for index, each in ipairs(lw_maps.maps) do
		local done, total = map_progress(player, data, each)
		local row
		if not data.discovered[each.id] then
			row = "#8a8a94" .. F(each.title)
		else
			row = (total > 0 and done == total and "#ffd84a" or "#ffffff") ..
				F(each.title .. (total > 0 and ("  %d/%d"):format(done, total) or ""))
		end
		rows[index] = row
		if each.id == map.id then
			current = index
		end
	end
	out[#out + 1] = ("textlist[9.9,1;7.3,3.6;lwx_list;%s;%d]"):format(
		table.concat(rows, ","), current)
	out[#out + 1] = "textarea[9.9,4.8;7.3,3.8;;;" .. F(details(player, data, map)) .. "]"
	if data.discovered[map.id] then
		out[#out + 1] = "button[9.9,8.8;3.6,0.8;lwx_travel;" .. F("Travel there") .. "]"
	end

	out[#out + 1] = "label[0.4,9.2;" .. F("Trail") .. "]"
	dropdown(data, "trail", 0.4, 9.45, out)
	out[#out + 1] = "label[4.2,9.2;" .. F("Lantern") .. "]"
	dropdown(data, "lantern", 4.2, 9.45, out)
	out[#out + 1] = "checkbox[0.4,10.7;lwx_free;" ..
		F("Free roam (hide expeditions)") .. ";false]"
	out[#out + 1] = "button_exit[15.2,10.3;2,0.8;lwx_close;Close]"
	return table.concat(out)
end

function lw_expedition.show_journal(player)
	core.show_formspec(player:get_player_name(), FORMNAME,
		lw_expedition.journal_formspec(player))
end

local function on_fields(player, fields)
	local name = player:get_player_name()
	if fields.lwx_free then
		lw_expedition.set_free(player, fields.lwx_free == "true")
		lw_expedition.show_journal(player)
		return
	end
	if lw_expedition.is_free(player) then
		return
	end
	local data = lw_expedition.progress(player)

	-- Every submission carries the dropdowns' values; only a change counts.
	local changed = false
	for _, kind in ipairs({"trail", "lantern"}) do
		local value = fields["lwx_" .. kind]
		if value then
			local titles, ids, index = choices(data, kind)
			for i, title in ipairs(titles) do
				if title == value and i ~= index then
					data[kind] = ids[i]
					changed = true
				end
			end
		end
	end
	if changed then
		lw_expedition.save(player)
		lw_expedition.apply_cosmetics(player)
	end

	-- A closed journal forgets the choice, so the next one opens where you are.
	if fields.quit then
		selected[name] = nil
		return
	end

	if fields.lwx_travel then
		local map = lw_maps.by_id[selected[name]]
		-- Checked here: the fields come from the client.
		if map and data.discovered[map.id] then
			core.close_formspec(name, FORMNAME)
			lw_maps.teleport(player, map.id, function(arrived)
				if arrived then
					core.chat_send_player(name, "Travelled to " .. map.title .. ".")
				end
			end)
		end
		return
	end

	for field in pairs(fields) do
		local id = field:match("^lwx_map_(.+)$")
		if id and lw_maps.by_id[id] then
			selected[name] = id
			changed = true
		end
	end
	if fields.lwx_list then
		local index = tonumber(fields.lwx_list:match("^%a+:(%d+)$"))
		local map = index and lw_maps.maps[index]
		if map then
			selected[name] = map.id
			changed = true
		end
	end
	if changed then
		lw_expedition.show_journal(player)
	end
end

core.register_on_player_receive_fields(function(player, formname, fields)
	if formname == FORMNAME then
		on_fields(player, fields)
		return true
	end
	-- The palette inventory's button (lw_core).
	if fields.lw_journal then
		lw_expedition.show_journal(player)
		return true
	end
end)

-- The journal as chat lines: what has been found and done.
local function summary(player)
	local data = lw_expedition.progress(player)
	local found, done = {}, {}
	for _, map in ipairs(lw_maps.maps) do
		if data.discovered[map.id] then
			found[#found + 1] = map.title
		end
	end
	for _, objective in ipairs(lw_expedition.list) do
		if data.done[objective.id] then
			done[#done + 1] = objective.title
		end
	end
	local function join(list)
		return #list > 0 and table.concat(list, ", ") or "none yet"
	end
	return ("Discovered (%d/%d): %s\nCompleted (%d/%d): %s"):format(
		#found, #lw_maps.maps, join(found),
		#done, #lw_expedition.offered(player), join(done))
end

core.register_chatcommand("journal", {
	params = "[list|free]",
	description = "Open the expedition journal; `list` prints it, " ..
		"`free` turns free roam on or off",
	func = function(name, param)
		local player = core.get_player_by_name(name)
		if not player then
			return false, "You have to be in the world."
		end
		param = param:trim()
		if param == "free" then
			local free = not lw_expedition.is_free(player)
			lw_expedition.set_free(player, free)
			return true, free and "Free roam on: expeditions are hidden."
				or "Free roam off: expeditions are back."
		elseif param == "list" then
			if lw_expedition.is_free(player) then
				return true, "Free roam is on. /journal free brings expeditions back."
			end
			return true, summary(player)
		end
		lw_expedition.show_journal(player)
		return true
	end,
})

core.register_on_leaveplayer(function(player)
	selected[player:get_player_name()] = nil
end)
