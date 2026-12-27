-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- A self-contained singlenode island. Surface plants are laid out as a
-- six-petal flower (center apples, petal grass, a short stem).

core.register_alias("mapgen_singlenode", "air")
core.register_alias("mapgen_stone", "flower_island:stone")
core.register_alias("mapgen_water_source", "flower_island:water")
core.register_alias("mapgen_river_water_source", "flower_island:water")
core.register_alias("mapgen_dirt", "flower_island:dirt")
core.register_alias("mapgen_dirt_with_grass", "flower_island:dirt_with_grass")
core.register_alias("mapgen_sand", "flower_island:sand")
core.register_node("flower_island:stone", {
	description = "Stone",
	tiles = {"default_stone.png"},
	groups = {cracky = 3},
})

core.register_node("flower_island:dirt", {
	description = "Dirt",
	tiles = {"default_dirt.png"},
	groups = {crumbly = 3, soil = 1},
})

core.register_node("flower_island:dirt_with_grass", {
	description = "Dirt with Grass",
	tiles = {
		"default_grass.png",
		"default_dirt.png",
		{name = "default_grass_side.png", tileable_vertical = false},
	},
	groups = {crumbly = 3, soil = 1},
})

core.register_node("flower_island:sand", {
	description = "Sand",
	tiles = {"default_sand.png"},
	groups = {crumbly = 3},
})

core.register_node("flower_island:water", {
	description = "Water",
	drawtype = "liquid",
	waving = 3,
	tiles = {"default_water.png^[opacity:160"},
	special_tiles = {
		{name = "default_water.png^[opacity:160", backface_culling = false},
		{name = "default_water.png^[opacity:160", backface_culling = true},
	},
	use_texture_alpha = "blend",
	paramtype = "light",
	walkable = false,
	pointable = false,
	diggable = false,
	buildable_to = true,
	is_ground_content = false,
	drowning = 1,
	liquidtype = "source",
	liquid_alternative_source = "flower_island:water",
	liquid_alternative_flowing = "flower_island:water",
	liquid_viscosity = 1,
	liquid_renewable = false,
	liquid_range = 0,
	post_effect_color = {a = 64, r = 100, g = 100, b = 200},
	groups = {water = 3, liquid = 3},
})

core.register_node("flower_island:plant", {
	description = "Island Grass",
	drawtype = "plantlike",
	waving = 1,
	tiles = {"default_junglegrass.png"},
	inventory_image = "default_junglegrass.png",
	wield_image = "default_junglegrass.png",
	paramtype = "light",
	sunlight_propagates = true,
	walkable = false,
	buildable_to = true,
	groups = {snappy = 3, attached_node = 1, flora = 1},
	selection_box = {
		type = "fixed",
		fixed = {-0.3, -0.5, -0.3, 0.3, 0.4, 0.3},
	},
})

core.register_node("flower_island:blossom", {
	description = "Island Blossom",
	drawtype = "plantlike",
	waving = 1,
	tiles = {"default_apple.png"},
	inventory_image = "default_apple.png",
	wield_image = "default_apple.png",
	paramtype = "light",
	sunlight_propagates = true,
	walkable = false,
	buildable_to = true,
	groups = {snappy = 3, attached_node = 1, flora = 1},
	selection_box = {
		type = "fixed",
		fixed = {-0.2, -0.5, -0.2, 0.2, 0.2, 0.2},
	},
})

core.register_node("flower_island:leaves", {
	description = "Leaves",
	drawtype = "allfaces_optional",
	tiles = {"default_leaves.png"},
	paramtype = "light",
	is_ground_content = false,
	groups = {snappy = 3},
})

local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local MODPATH = core.get_modpath("flower_island")
local layout = dofile(MODPATH .. DIR_DELIM .. "layout.lua")
local SURFACE_Y = layout.SURFACE_Y

-- New chunks are written and lit in the mapgen environment (mapgen.lua), on the
-- emerge thread.
core.register_mapgen_script(MODPATH .. DIR_DELIM .. "mapgen.lua")
mapgen_box.register_liquid_update(layout)

core.settings:set("static_spawnpoint", "0," .. (SURFACE_Y + 2) .. ",0")
if core.set_mapgen_setting then
	core.set_mapgen_setting("mg_name", "singlenode", true)
end

core.register_on_newplayer(function(player)
	player:set_pos({x = 0, y = SURFACE_Y + 2, z = 0})
	local inv = player:get_inventory()
	inv:add_item("main", "flower_island:plant 32")
	inv:add_item("main", "flower_island:blossom 16")
end)
