-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- What there is to do on each map. Data only: a new map adds its own with
-- lw_expedition.register(map_id, {objectives = {...}}).
--
-- Positions are map-local, the frame lw_maps and the schematic generator use:
-- `at` is the node a visitor's feet are in (for "reach", "timed_run" and
-- collect `points`) or the node itself (for "interact").
-- util/content/test_luanti_web_expedition.py checks every one against the
-- committed schematics, so a regenerated map that moves a landmark fails there.
--
--   reach      {at, radius?}                  stand there
--   interact   {at, node}                     punch or right click that node
--   collect    {points = {...}, radius?}      visit every point, in any order
--   collect    {dig = {node, ...}}            dig one of each on this map
--   timed_run  {start, finish, limit, radius?} leave `start`, reach `finish`
--                                             within `limit` seconds
--   photo      {at, radius?}                  take a photo standing there
--                                             (web client only, see lw_photo)

local register = lw_expedition.register

register("lighthouse_tide", {objectives = {
	{id = "light_lighthouse", type = "interact",
		title = "Light the lighthouse",
		hint = "Climb the tower and punch the lamp in the lantern room.",
		at = {x = 8, y = 20, z = 8}, node = "lw_nodes:lamp"},
}})

register("mirror_hall", {objectives = {
	{id = "crystal_skull", type = "reach",
		title = "Find the crystal skull",
		hint = "It waits under the vault, at the end of the path.",
		at = {x = 13, y = 4, z = 15}},
}})

register("snow_mountain", {objectives = {
	{id = "summit", type = "reach",
		title = "Stand on the summit",
		hint = "Follow the spiral trail up to the railed overlook.",
		at = {x = 21, y = 24, z = 19}},
}})

register("halloween", {objectives = {
	{id = "haunted_attic", type = "reach",
		title = "Visit the haunted attic",
		hint = "A plank stair goes up inside the house.",
		at = {x = 25, y = 9, z = 27}, radius = 2},
}})

register("fruit_garden", {objectives = {
	{id = "watermelon", type = "reach",
		title = "Get inside the watermelon",
		hint = "Its doorway is on the path side.",
		at = {x = 11, y = 5, z = 12}},
}})

register("christmas", {objectives = {
	{id = "village_bell", type = "interact",
		title = "Ring the village bell",
		hint = "Climb the bell tower by the causeway and punch the gold bell.",
		at = {x = 3, y = 17, z = 26}, node = "lw_nodes:gold_trim"},
}})

register("laser_serpent", {objectives = {
	{id = "serpent_console", type = "interact",
		title = "Retune the serpent",
		hint = "Punch the console at the end of the walk.",
		at = {x = 2, y = 5, z = 17}, node = "lw_maps:serpent_switch"},
}})

register("crater_rim", {objectives = {
	{id = "rim_circuit", type = "collect",
		title = "Loop the crater",
		hint = "Stand on all four viewing platforms round the rim.",
		points = {
			{x = 26, y = 14, z = 18}, {x = 18, y = 16, z = 26},
			{x = 10, y = 18, z = 18}, {x = 18, y = 15, z = 10},
		}},
}})

register("waterfall_cascade", {objectives = {
	{id = "three_geodes", type = "collect",
		title = "Collect three gems",
		hint = "Dig a red, a yellow and a blue geode, holding a block, not a tool.",
		dig = {"lw_cascade:geode_red", "lw_cascade:geode_yellow",
			"lw_cascade:geode_blue"}},
}})

register("slot_canyon", {objectives = {
	{id = "slot_run", type = "timed_run",
		title = "Run the slot canyon",
		hint = "Start at the rim lookout and get back down to the canyon's " ..
			"mouth in 40 seconds.",
		start = {x = 2, y = 24, z = 2}, finish = {x = 8, y = 4, z = 27},
		limit = 40},
}})

register("crystal_tower", {objectives = {
	{id = "tower_crown", type = "reach",
		title = "Climb the crystal tower",
		hint = "Take the spiral stair to the open crown.",
		at = {x = 12, y = 36, z = 12}},
}})

register("sky_arches", {objectives = {
	{id = "sky_beacon", type = "reach",
		title = "Cross the sky arches",
		hint = "The beacon stands on the highest platform.",
		at = {x = 3, y = 28, z = 24}},
}})

register("storm_coast", {objectives = {
	{id = "headland", type = "reach",
		title = "Brave the headland",
		hint = "Walk the cliff path out to the glass platform.",
		at = {x = 13, y = 13, z = 2}},
}})

register("cliff_rim", {objectives = {
	{id = "chasm_photo", type = "photo",
		title = "Photograph the chasm",
		hint = "Walk out to the final glass lip and take a photo (P, or the " ..
			"Photo button).",
		at = {x = 22, y = 19, z = 27}},
}})

register("alpine_ridge", {objectives = {
	{id = "summit_photo", type = "photo",
		title = "A picture from the far summit",
		hint = "Cross the ice bridge, climb to the flag and take a photo (P, " ..
			"or the Photo button).",
		at = {x = 3, y = 12, z = 5}},
}})
