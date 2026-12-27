-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- A world mod for util/content/compare_worldgen.py: generates an area and
-- writes what is in it to <world>/dump-<stage>.txt, one line per fact, then
-- stops the server. Not part of any game.

local min = core.setting_get_pos("compare_min")
local max = core.setting_get_pos("compare_max")
local run_commands = core.settings:get_bool("compare_commands", false)

local BLOCK = core.MAP_BLOCKSIZE

local function serialize_fields(fields)
	local keys = {}
	for key in pairs(fields) do
		keys[#keys + 1] = key
	end
	table.sort(keys)
	local out = {}
	for _, key in ipairs(keys) do
		out[#out + 1] = ("%q=%q"):format(key, fields[key])
	end
	return (table.concat(out, " "):gsub("\n", "n"))
end

-- Nodes that may own a node timer.
local function timer_nodes()
	local names = {}
	for name, def in pairs(core.registered_nodes) do
		if def.on_timer or def.on_construct then
			names[#names + 1] = name
		end
	end
	table.sort(names)
	return names
end

local function write_dump(stage)
	local path = core.get_worldpath() .. DIR_DELIM .. "dump-" .. stage .. ".txt"
	local file = assert(io.open(path, "w"))
	local names = timer_nodes()
	local counts = {blocks = 0, air = 0, meta = 0, timers = 0, ignore = 0}
	local content_names = {}
	local data, param2 = {}, {}

	for bz = min.z, max.z, BLOCK do
	for by = min.y, max.y, BLOCK do
	for bx = min.x, max.x, BLOCK do
		local p1 = vector.new(bx, by, bz)
		local p2 = vector.new(bx + BLOCK - 1, by + BLOCK - 1, bz + BLOCK - 1)
		local vm = VoxelManip()
		local emin, emax = vm:read_from_map(p1, p2)
		assert(vector.equals(emin, p1) and vector.equals(emax, p2))
		vm:get_data(data)
		vm:get_param2_data(param2)
		local light = vm:get_light_data()
		local text, p2s, lights = {}, {}, {}
		for i = 1, BLOCK * BLOCK * BLOCK do
			local id = data[i]
			local name = content_names[id]
			if not name then
				name = core.get_name_from_content_id(id)
				content_names[id] = name
			end
			if name == "ignore" then
				counts.ignore = counts.ignore + 1
			elseif name == "air" then
				counts.air = counts.air + 1
			end
			text[i] = name
			p2s[i] = tostring(param2[i])
			lights[i] = tostring(light[i])
		end
		local where = core.pos_to_string(p1)
		counts.blocks = counts.blocks + 1
		file:write("content ", where, " ", core.sha1(table.concat(text, ",")), "\n")
		file:write("param2 ", where, " ", core.sha1(table.concat(p2s, ",")), "\n")
		file:write("light ", where, " ", core.sha1(table.concat(lights, ",")), "\n")

		local with_meta = core.find_nodes_with_meta(p1, p2)
		table.sort(with_meta, function(a, b)
			return core.hash_node_position(a) < core.hash_node_position(b)
		end)
		for _, pos in ipairs(with_meta) do
			local meta = core.get_meta(pos):to_table()
			if next(meta.fields) then
				counts.meta = counts.meta + 1
				file:write("meta ", core.pos_to_string(pos), " ",
					serialize_fields(meta.fields), "\n")
			end
		end

		for _, pos in ipairs(core.find_nodes_in_area(p1, p2, names)) do
			local timer = core.get_node_timer(pos)
			if timer:is_started() then
				counts.timers = counts.timers + 1
				file:write("timer ", core.pos_to_string(pos), " ",
					tostring(timer:get_timeout()), "\n")
			end
		end
	end
	end
	end

	file:close()
	core.log("action", ("[worldgen_dump] %s: blocks=%d solid=%d meta=%d timers=%d ignore=%d")
		:format(stage, counts.blocks,
			counts.blocks * BLOCK * BLOCK * BLOCK - counts.air - counts.ignore,
			counts.meta, counts.timers, counts.ignore))
end

-- /lw_schem place and /lw_export, which report by chat message when they are
-- done. There is no player to read it, so listen for it.
local waiting
local chat_send_player = core.chat_send_player
core.chat_send_player = function(name, message, ...)
	if waiting and message:find(waiting.text, 1, true) then
		local done = waiting.done
		waiting = nil
		core.after(0, done)
	end
	return chat_send_player(name, message, ...)
end

local function command(name, param, reply, done)
	waiting = {text = reply, done = done}
	local ok, message = core.registered_chatcommands[name].func("singleplayer", param)
	assert(ok, message)
end

local function exercise_commands(done)
	-- Damage two committed pieces, have them stamped back, then export.
	for x = -3, 3 do
		for y = 8, 12 do
			core.remove_node({x = x, y = y, z = -8})
		end
	end
	core.remove_node({x = 0, y = 9, z = 57})
	command("lw_schem", "place plaza_fountain", "Stamped", function()
		command("lw_schem", "place theater", "Stamped", function()
			write_dump("restamped")
			command("lw_export", "", "Exported", done)
		end)
	end)
end

local function finish()
	core.request_shutdown()
end

core.after(0, function()
	core.emerge_area(min, max, function(_, action, remaining)
		assert(action ~= core.EMERGE_ERRORED and action ~= core.EMERGE_CANCELLED,
			"emerge failed")
		if remaining > 0 then
			return
		end
		-- After every other on-emerge callback the game queued at startup.
		core.after(1, function()
			write_dump("generated")
			if run_commands and core.registered_chatcommands.lw_schem then
				exercise_commands(finish)
			else
				finish()
			end
		end)
	end)
end)
