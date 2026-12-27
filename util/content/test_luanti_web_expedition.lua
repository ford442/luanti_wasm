#!/usr/bin/env lua
-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Headless checks for lw_expedition. Stubs `core`, loads lw_nodes, lw_maps,
-- lw_tools and lw_expedition, and drives discovery, objectives, the journal
-- and rewards through lw_maps' own position watcher.
--
--   lua util/content/test_luanti_web_expedition.lua
--   (also invoked by util/content/test_luanti_web_expedition.py)
--
-- It also prints every map's spawn and every objective target in map-local
-- coordinates (`SPAWN` and `TARGET` lines), which the Python half checks
-- against the committed schematics.

local ROOT = arg[0]:match("^(.*)/util/content/") or "."
local MODS = ROOT .. "/games/luanti_web/mods"

local failures = 0
local function assert_true(cond, message)
	if not cond then
		failures = failures + 1
		io.stderr:write("FAIL: " .. message .. "\n")
	end
end
local function assert_eq(got, expected, message)
	assert_true(got == expected, ("%s: got %s, expected %s"):format(message,
		tostring(got), tostring(expected)))
end

function string.trim(s)
	return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end
function table.copy(t)
	if type(t) ~= "table" then
		return t
	end
	local out = {}
	for k, v in pairs(t) do
		out[table.copy(k)] = table.copy(v)
	end
	return out
end
DIR_DELIM = "/"
vector = {}
dofile(ROOT .. "/builtin/common/vector.lua")

--------------------------------------------------------------------------
-- Stub engine
--------------------------------------------------------------------------

-- A JSON stand-in: what is written comes back as a deep copy, and, like
-- core.write_json, an empty table cannot be written as an object.
local stored_json = {}
local function check_json(value, path)
	if type(value) == "table" then
		assert(next(value) ~= nil, "write_json of an empty table at " .. path)
		for k, v in pairs(value) do
			assert(type(k) == "string", "non-string key at " .. path)
			check_json(v, path .. "." .. k)
		end
	end
end

local world = {}
local hooks = {globalstep = {}, mods_loaded = {}, dignode = {}, joinplayer = {},
	leaveplayer = {}, fields = {}}
local commands, players, chats, afters = {}, {}, {}, {}
local spawners, next_spawner = {}, 0
local shown_formspecs = {}
local settings = {}

core = setmetatable({
	registered_nodes = {},
	registered_items = {},
	registered_entities = {},
	get_modpath = function(name) return MODS .. "/" .. name end,
	get_current_modname = function() return "lw_expedition" end,
	register_node = function(name, def)
		def.name = name
		core.registered_nodes[name] = def
		core.registered_items[name] = def
	end,
	register_craftitem = function(name, def)
		def.name = name
		core.registered_items[name] = def
	end,
	register_tool = function(name, def) core.register_craftitem(name, def) end,
	override_item = function(name, changes)
		for k, v in pairs(changes) do
			core.registered_items[name][k] = v
		end
	end,
	register_chatcommand = function(name, def) commands[name] = def end,
	register_globalstep = function(fn) table.insert(hooks.globalstep, fn) end,
	register_on_mods_loaded = function(fn) table.insert(hooks.mods_loaded, fn) end,
	register_on_dignode = function(fn) table.insert(hooks.dignode, fn) end,
	register_on_joinplayer = function(fn) table.insert(hooks.joinplayer, fn) end,
	register_on_leaveplayer = function(fn) table.insert(hooks.leaveplayer, fn) end,
	register_on_player_receive_fields = function(fn) table.insert(hooks.fields, fn) end,
	get_node = function(pos)
		return world[pos.x .. "," .. pos.y .. "," .. pos.z] or {name = "air", param2 = 0}
	end,
	get_connected_players = function() return players end,
	get_player_by_name = function(name)
		for _, player in ipairs(players) do
			if player:get_player_name() == name then
				return player
			end
		end
	end,
	chat_send_player = function(name, text)
		chats[name] = chats[name] or {}
		table.insert(chats[name], text)
	end,
	after = function(_, fn) table.insert(afters, fn) end,
	get_us_time = function() return 0 end,
	get_gametime = function() return 0 end,
	add_particlespawner = function(def)
		next_spawner = next_spawner + 1
		spawners[next_spawner] = def
		return next_spawner
	end,
	delete_particlespawner = function(id) spawners[id] = nil end,
	get_objects_inside_radius = function() return {} end,
	formspec_escape = function(s)
		return (s:gsub("\\", "\\\\"):gsub("%]", "\\]"):gsub("%[", "\\[")
			:gsub(";", "\\;"):gsub(",", "\\,"):gsub("%$", "\\$"))
	end,
	show_formspec = function(name, formname, spec)
		shown_formspecs[name] = {formname = formname, spec = spec}
	end,
	close_formspec = function(name) shown_formspecs[name] = nil end,
	write_json = function(value)
		check_json(value, "$")
		table.insert(stored_json, table.copy(value))
		return "json:" .. #stored_json
	end,
	parse_json = function(text)
		return table.copy(stored_json[tonumber(text:match("^json:(%d+)$"))])
	end,
	settings = {
		get_bool = function(_, key, default)
			if settings[key] == nil then
				return default
			end
			return settings[key]
		end,
		get = function() return nil end,
	},
}, {__index = function() return function() end end})

local function make_player(name, meta)
	local player = {name = name, pos = vector.new(0, 9, -14), meta = meta or {},
		huds = {}, next_hud = 0, position_reads = 0}
	function player:get_player_name() return self.name end
	function player:is_player() return true end
	function player:get_pos()
		self.position_reads = self.position_reads + 1
		return vector.copy(self.pos)
	end
	function player:set_pos(pos) self.pos = vector.copy(pos) end
	function player:get_meta()
		local store = self.meta
		return {
			get_string = function(_, k) return store[k] or "" end,
			set_string = function(_, k, v) store[k] = v end,
		}
	end
	function player:hud_add(def)
		-- The engine reads both halves of a size.
		assert(not def.size or (def.size.x and def.size.y), "hud size needs x and y")
		self.next_hud = self.next_hud + 1
		self.huds[self.next_hud] = def
		return self.next_hud
	end
	function player:hud_remove(id) self.huds[id] = nil end
	function player:hud_change(id, field, value) self.huds[id][field] = value end
	function player:set_sky() end
	function player:override_day_night_ratio() end
	return player
end

local function join(name, meta)
	local player = make_player(name, meta)
	table.insert(players, player)
	for _, fn in ipairs(hooks.joinplayer) do
		fn(player)
	end
	return player
end

local function leave(player)
	for _, fn in ipairs(hooks.leaveplayer) do
		fn(player)
	end
	for i, other in ipairs(players) do
		if other == player then
			table.remove(players, i)
			break
		end
	end
end

-- The server stepping for `seconds`, in the watcher's half-second ticks.
local function run(seconds)
	for _ = 1, math.floor(seconds * 2 + 0.5) do
		for _, fn in ipairs(hooks.globalstep) do
			fn(0.5)
		end
	end
end

--------------------------------------------------------------------------
-- Load
--------------------------------------------------------------------------

for _, mod in ipairs({"lw_nodes", "lw_maps"}) do
	dofile(MODS .. "/" .. mod .. "/init.lua")
end
-- A tool that keeps the punch to itself, like the ones in the starter kit.
local used = 0
core.register_tool("lw_tools:stand_in", {on_use = function()
	used = used + 1
end})

-- lw_cascade's geodes are all the objectives need of it.
for _, color in ipairs({"red", "yellow", "blue"}) do
	core.register_node("lw_cascade:geode_" .. color, {})
end
dofile(MODS .. "/lw_tools/logic.lua")
dofile(MODS .. "/lw_photo/init.lua")
dofile(MODS .. "/lw_expedition/init.lua")
for _, fn in ipairs(hooks.mods_loaded) do
	fn()
end

local X = lw_expedition

local function world_of(map_id, at)
	return lw_maps.to_world(lw_maps.by_id[map_id], at)
end

-- A player's feet position standing in a map-local cell.
local function stand(player, map_id, at)
	player.pos = vector.offset(world_of(map_id, at), 0, -0.5, 0)
end

local function said(name, needle)
	for _, line in ipairs(chats[name] or {}) do
		if line:find(needle, 1, true) then
			return true
		end
	end
	return false
end

for _, map in ipairs(lw_maps.maps) do
	print(("SPAWN %s %d %d %d"):format(map.id, map.spawn.x - map.origin.x,
		map.spawn.y - map.origin.y, map.spawn.z - map.origin.z))
end
for _, o in ipairs(X.list) do
	local origin = lw_maps.by_id[o.map].origin
	local function line(kind, pos, extra)
		print(("TARGET %s %s %s %d %d %d %s"):format(o.map, o.id, kind,
			pos.x - origin.x, pos.y - origin.y, pos.z - origin.z, extra or "-"))
	end
	if o.type == "reach" or o.type == "photo" then
		line("reach", o.pos)
	elseif o.type == "interact" then
		line("interact", o.pos, o.node)
	elseif o.points then
		for _, pos in ipairs(o.parts) do
			line("reach", pos)
		end
	elseif o.dig then
		for _, node in ipairs(o.dig) do
			print(("TARGET %s %s dig 0 0 0 %s"):format(o.map, o.id, node))
		end
	else
		line("start", o.start_pos)
		line("finish", o.finish_pos, tostring(o.limit))
	end
end

--------------------------------------------------------------------------
-- Tests
--------------------------------------------------------------------------

assert_true(#X.list >= 12, "about a dozen objectives, got " .. #X.list)
local walkable = 0
for _, o in ipairs(X.list) do
	walkable = walkable + (o.type ~= "photo" and 1 or 0)
end
assert_eq(walkable, X.rewards[#X.rewards].need,
	"the last reward needs every objective that works without a camera")

local ann = join("ann")
local bob = join("bob")

-- Off the maps: nothing, and the watcher is the only one reading positions.
local reads = ann.position_reads
local checks = 0
local real_check = X.check
X.check = function(player, ...)
	if player == ann then
		checks = checks + 1
	end
	return real_check(player, ...)
end
run(10)
assert_eq(ann.position_reads - reads, 20, "position reads are lw_maps' two a second")
assert_true(checks >= 9 and checks <= 10, "one objective check a second, got " .. checks)
X.check = real_check
assert_true(next(X.progress(ann).discovered) == nil, "nothing discovered at the hub")

-- Discovery, once, with a title that goes away again.
stand(ann, "mirror_hall", {x = 0, y = 4, z = 15})
run(3)
assert_true(X.progress(ann).discovered.mirror_hall, "arriving discovers the map")
assert_true(X.progress(bob).discovered.mirror_hall == nil, "only for who arrived")
assert_true(said("ann", "Discovered Mirror hall"), "discovery is announced")
assert_true(said("ann", "Find the crystal skull"), "with its objectives")
-- What is on screen: everything but lw_photo's invisible caption element.
local function shown(player)
	local count = 0
	for _, def in pairs(player.huds) do
		count = count + (def.name ~= "photo_caption" and 1 or 0)
	end
	return count
end
assert_eq(shown(ann), 2, "title and subtitle")
for _, fn in ipairs(afters) do
	fn()
end
afters = {}
assert_eq(shown(ann), 0, "the title is removed")
local lines = #chats.ann
run(3)
assert_eq(#chats.ann, lines, "staying is silent")

-- reach
stand(ann, "mirror_hall", {x = 13, y = 4, z = 15})
run(2)
assert_true(X.progress(ann).done.crystal_skull, "reaching the skull")
assert_true(X.progress(bob).done.crystal_skull == nil, "progress is per player")

-- interact, through the node's own on_punch
local lamp = world_of("lighthouse_tide", {x = 8, y = 20, z = 8})
world[lamp.x .. "," .. lamp.y .. "," .. lamp.z] = {name = "lw_nodes:lamp", param2 = 0}
core.registered_nodes["lw_nodes:lamp"].on_punch(
	vector.offset(lamp, 1, 0, 0), {name = "lw_nodes:lamp"}, ann)
assert_true(X.progress(ann).done.light_lighthouse == nil, "another lamp does nothing")
core.registered_nodes["lw_nodes:lamp"].on_punch(lamp, {name = "lw_nodes:lamp"}, ann)
assert_true(X.progress(ann).done.light_lighthouse, "punching the lamp")
assert_true(core.registered_nodes["lw_nodes:lamp"].on_rightclick == nil,
	"a lamp gains no right click, so visitors can build against it")

-- With a tool in hand the punch never reaches the node; the use counts.
core.registered_items["lw_tools:stand_in"].on_use({},
	bob, {type = "node", under = lamp})
assert_true(X.progress(bob).done.light_lighthouse, "using a tool on the lamp")
assert_eq(used, 1, "and the tool still works")
core.registered_items["lw_tools:stand_in"].on_use({}, bob, {type = "nothing"})
assert_eq(used, 2, "pointing at nothing")
X.progress(bob).done.light_lighthouse = nil

-- The serpent console keeps its own on_punch.
local console = world_of("laser_serpent", {x = 2, y = 5, z = 17})
world[console.x .. "," .. console.y .. "," .. console.z] =
	{name = "lw_maps:serpent_switch", param2 = 0}
local punched = 0
local real_console = lw_maps.punch_console
lw_maps.punch_console = function() punched = punched + 1 end
core.registered_nodes["lw_maps:serpent_switch"].on_punch(console,
	{name = "lw_maps:serpent_switch"}, bob)
lw_maps.punch_console = real_console
assert_true(X.progress(bob).done.serpent_console, "punching the console")
assert_eq(punched, 1, "and the console still works")

-- Two objectives: the first trail goes on, for this player only.
assert_true(said("ann", "Reward unlocked: Gold dust trail"), "trail unlocked")
assert_eq(X.progress(ann).trail, "gold", "and worn")
local worn = 0
for _, def in pairs(spawners) do
	if def.attached == ann then
		worn = worn + 1
	end
end
assert_eq(worn, 1, "one trail spawner on ann")

-- collect points, in any order
for i, point in ipairs({{x = 18, y = 15, z = 10}, {x = 10, y = 18, z = 18},
		{x = 26, y = 14, z = 18}, {x = 18, y = 16, z = 26}}) do
	stand(ann, "crater_rim", point)
	run(2)
	if i == 3 then
		assert_true(X.progress(ann).done.rim_circuit == nil, "three of four is not all")
		assert_true(said("ann", "Loop the crater: 3/4"), "progress is told")
	end
end
assert_true(X.progress(ann).done.rim_circuit, "all four platforms")
assert_true(next(X.progress(ann).parts) == nil, "no parts left over")

-- collect by digging, only on that map
local cascade = lw_maps.by_id.waterfall_cascade
local function dig(player, color, pos)
	for _, fn in ipairs(hooks.dignode) do
		fn(pos, {name = "lw_cascade:geode_" .. color}, player)
	end
end
dig(ann, "red", vector.new(0, 9, 0))
assert_true(next(X.progress(ann).parts) == nil, "a geode off the cascade counts for nothing")
local on_cascade = vector.offset(cascade.min, 5, 5, 40)
dig(ann, "red", on_cascade)
dig(ann, "red", on_cascade)
dig(ann, "yellow", on_cascade)
assert_true(X.progress(ann).done.three_geodes == nil, "two colours are not three")
dig(ann, "blue", on_cascade)
assert_true(X.progress(ann).done.three_geodes, "one geode of each colour")

-- Timed run: the clock holds at the start, and the finish must be in time.
local start = {x = 2, y = 24, z = 2}
local finish = {x = 8, y = 4, z = 27}
local elsewhere = {x = 8, y = 22, z = 7}
stand(ann, "slot_canyon", start)
run(60)
stand(ann, "slot_canyon", elsewhere)
run(45)
assert_true(said("ann", "Run the slot canyon: out of time"), "the limit runs out")
stand(ann, "slot_canyon", finish)
run(2)
assert_true(X.progress(ann).done.slot_run == nil, "no finish without a run")
stand(ann, "slot_canyon", start)
run(60)
stand(ann, "slot_canyon", elsewhere)
run(20)
stand(ann, "slot_canyon", finish)
run(2)
assert_true(X.progress(ann).done.slot_run, "down in time")

-- Leaving the map abandons a run.
stand(bob, "slot_canyon", start)
run(2)
bob.pos = vector.new(0, 9, -14)
run(2)
stand(bob, "slot_canyon", finish)
run(2)
assert_true(X.progress(bob).done.slot_run == nil, "a run does not survive leaving")

-- Rewards: five objectives so far unlock the paint colours.
assert_eq(X.count_done(X.progress(ann)), 5, "five done")
local function paints(player)
	local seen = {}
	local stack = {name = "lw_nodes:wool_white"}
	local meta = {}
	stack.get_meta = function()
		return {
			get_string = function(_, k) return meta[k] or "" end,
			set_string = function(_, k, v) meta[k] = v end,
			get_int = function(_, k) return tonumber(meta[k]) or 0 end,
			set_int = function(_, k, v) meta[k] = v end,
		}
	end
	for _ = 1, 40 do
		lw_tools.cycle_wool(stack, 1, player)
		seen[lw_tools.get_paint_node(stack)] = true
	end
	return seen
end
assert_true(paints(ann)["lw_expedition:wool_teal"], "ann paints teal")
assert_true(not paints(bob)["lw_expedition:wool_teal"], "bob does not yet")
assert_eq(core.registered_nodes["lw_expedition:wool_teal"].groups.not_in_creative_inventory, 1,
	"reward wool stays out of the palette")

-- A reload: a new player object, the same meta.
local meta = ann.meta
leave(ann)
assert_true(next(spawners) == nil or (function()
	for _, def in pairs(spawners) do
		if def.attached == ann then
			return false
		end
	end
	return true
end)(), "leaving takes the trail with it")
ann = join("ann", meta)
local data = X.progress(ann)
assert_true(data.discovered.mirror_hall and data.done.crystal_skull
	and data.done.slot_run, "the journal survives a reload")

local ok, text = commands.journal.func("ann", "list")
assert_true(ok and text:find("Mirror hall", 1, true)
	and text:find("Find the crystal skull", 1, true), "/journal list")

-- The journal: travel only to what has been discovered.
local travelled = {}
local real_teleport = lw_maps.teleport
lw_maps.teleport = function(_, id) travelled[#travelled + 1] = id end
local function submit(player, fields, formname)
	for _, fn in ipairs(hooks.fields) do
		if fn(player, formname or "lw_expedition:journal", fields) then
			return
		end
	end
end
assert_true(commands.journal.func("ann", ""), "/journal")
assert_true(shown_formspecs.ann.spec:find("lwx_map_fruit_garden", 1, true),
	"the atlas has every island")
submit(ann, {lwx_map_fruit_garden = "1"})
assert_true(not shown_formspecs.ann.spec:find("lwx_travel", 1, true),
	"no travel button for an undiscovered map")
submit(ann, {lwx_travel = "1"})
assert_eq(#travelled, 0, "a forged travel request is refused")
submit(ann, {lwx_map_mirror_hall = "1"})
assert_true(shown_formspecs.ann.spec:find("lwx_travel", 1, true), "travel is offered")
submit(ann, {lwx_travel = "1"})
assert_eq(travelled[1], "mirror_hall", "and goes there")
lw_maps.teleport = real_teleport
shown_formspecs.ann = nil
submit(ann, {lw_journal = "1"}, "")
assert_true(shown_formspecs.ann, "the palette button opens the journal")

-- Taking a trail off keeps it off.
submit(ann, {lwx_trail = "Off"})
assert_eq(X.progress(ann).trail, "off", "trail off")

-- Photo mode. Every player gets the invisible caption element; it follows the
-- map they are on.
local function caption_of(player)
	for _, def in pairs(player.huds) do
		if def.name == "photo_caption" then
			assert_eq(def.text, "", "the caption element draws nothing")
			return def.text2
		end
	end
end
stand(ann, "cliff_rim", {x = 22, y = 19, z = 27})
run(2)
assert_eq(caption_of(ann), "Cliff Rim Overlook", "the caption names the map")

-- A photo objective is not there for a client that takes no photos.
local function total(name)
	local _, listed = commands.journal.func(name, "list")
	return tonumber(listed:match("Completed %(%d+/(%d+)%)"))
end
assert_eq(total("ann"), 13, "no camera, no photo objectives")
assert_true(commands.photo_ready.func("ann"), "the client says it has a camera")
assert_eq(total("ann"), 15, "a camera adds them")
assert_eq(total("bob"), 13, "bob's client is another matter")

stand(ann, "cliff_rim", {x = 19, y = 7, z = 16})
commands.photo_taken.func("ann")
assert_true(X.progress(ann).done.chasm_photo == nil, "not from that balcony")
stand(ann, "cliff_rim", {x = 22, y = 19, z = 27})
run(2)
assert_true(X.progress(ann).done.chasm_photo == nil, "standing there is not a photo")
commands.photo_taken.func("ann")
assert_true(X.progress(ann).done.chasm_photo, "a photo from the glass lip")
assert_true(said("ann", "Objective complete: Photograph the chasm"), "announced")
ann.pos = vector.new(0, 9, -14)
commands.photo_taken.func("ann")
run(2)
assert_eq(caption_of(ann), "Luanti Web", "off the maps")

-- Free roam: no discoveries, no rewards shown; per player.
submit(ann, {lwx_free = "true"})
assert_true(X.is_free(ann), "free roam on")
assert_true(not X.is_free(bob), "bob is unaffected")
stand(ann, "christmas", {x = 0, y = 4, z = 20})
lines = #chats.ann
run(3)
assert_true(X.progress(ann).discovered.christmas == nil, "free roam discovers nothing")
assert_eq(#chats.ann, lines, "and says nothing")
assert_true(not paints(ann)["lw_expedition:wool_teal"], "free roam hides the rewards")
submit(ann, {lwx_free = "false"})
run(3)
assert_true(X.progress(ann).discovered.christmas, "back again")

settings.lw_expedition_free_roam = true
local carol = join("carol")
assert_true(X.is_free(carol), "the server setting is the default")
assert_true(not X.is_free(ann), "a player's own choice wins")

if failures > 0 then
	io.stderr:write(failures .. " failure(s)\n")
	os.exit(1)
end
print("test_luanti_web_expedition.lua: all checks passed")
