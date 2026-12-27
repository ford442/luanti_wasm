-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Spire Tunnel: a mountain spire with a spiral walkway tunnel and
-- decorative tile set for beautifying chambers and galleries.

core.register_alias("mapgen_singlenode", "air")
core.register_alias("mapgen_stone", "spire_tunnel:stone")
core.register_alias("mapgen_water_source", "spire_tunnel:water")
core.register_alias("mapgen_river_water_source", "spire_tunnel:water")
core.register_alias("mapgen_dirt", "spire_tunnel:dirt")
core.register_alias("mapgen_dirt_with_grass", "spire_tunnel:dirt_with_grass")
core.register_alias("mapgen_sand", "spire_tunnel:sand")

--------------------------------------------------------------------
-- Terrain
--------------------------------------------------------------------

core.register_node("spire_tunnel:stone", {
	description = "Mountain Stone",
	tiles = {"st_stone.png"},
	groups = {cracky = 3},
})

core.register_node("spire_tunnel:stone_dark", {
	description = "Dark Mountain Stone",
	tiles = {"st_stone_dark.png"},
	groups = {cracky = 3},
})

core.register_node("spire_tunnel:basalt", {
	description = "Basalt Column",
	tiles = {"st_basalt.png"},
	groups = {cracky = 2},
})

core.register_node("spire_tunnel:dirt", {
	description = "Dirt",
	tiles = {"st_dirt.png"},
	groups = {crumbly = 3, soil = 1},
})

core.register_node("spire_tunnel:dirt_with_grass", {
	description = "Dirt with Grass",
	tiles = {
		"st_grass.png",
		"st_dirt.png",
		{name = "default_grass_side.png", tileable_vertical = false},
	},
	groups = {crumbly = 3, soil = 1},
})

core.register_node("spire_tunnel:sand", {
	description = "Sand",
	tiles = {"default_sand.png"},
	groups = {crumbly = 3},
})

core.register_node("spire_tunnel:snow", {
	description = "Snow Cap",
	tiles = {"st_snow.png"},
	groups = {crumbly = 3},
})

core.register_node("spire_tunnel:water", {
	description = "Water",
	drawtype = "liquid",
	waving = 3,
	tiles = {"st_water.png"},
	special_tiles = {
		{name = "st_water.png", backface_culling = false},
		{name = "st_water.png", backface_culling = true},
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
	liquid_alternative_source = "spire_tunnel:water",
	liquid_alternative_flowing = "spire_tunnel:water",
	liquid_viscosity = 1,
	liquid_renewable = false,
	liquid_range = 0,
	post_effect_color = {a = 70, r = 40, g = 80, b = 150},
	groups = {water = 3, liquid = 3},
})

--------------------------------------------------------------------
-- Beautifying / decorative tiles
--------------------------------------------------------------------

core.register_node("spire_tunnel:moss_stone", {
	description = "Mossy Stone",
	tiles = {"st_moss.png"},
	groups = {cracky = 3},
})

core.register_node("spire_tunnel:carved_stone", {
	description = "Carved Stone",
	tiles = {"st_carved.png"},
	groups = {cracky = 2},
})

core.register_node("spire_tunnel:spire_brick", {
	description = "Spire Brick",
	tiles = {"st_brick.png"},
	groups = {cracky = 2},
})

core.register_node("spire_tunnel:marble", {
	description = "Marble",
	tiles = {"st_marble.png"},
	groups = {cracky = 2},
})

core.register_node("spire_tunnel:obsidian", {
	description = "Obsidian Panel",
	tiles = {"st_obsidian.png"},
	groups = {cracky = 1},
})

core.register_node("spire_tunnel:path", {
	description = "Tunnel Path Stone",
	tiles = {"st_path.png"},
	groups = {cracky = 3},
})

core.register_node("spire_tunnel:gold_trim", {
	description = "Gold Trim",
	tiles = {"st_gold_trim.png"},
	light_source = 3,
	groups = {cracky = 2},
})

core.register_node("spire_tunnel:rune_block", {
	description = "Rune Block",
	tiles = {"st_rune.png"},
	light_source = 5,
	groups = {cracky = 2},
	paramtype = "light",
})

-- Crystals (glowing plantlike / nodebox accents)
local function register_crystal(name, desc, tile, light)
	core.register_node("spire_tunnel:" .. name, {
		description = desc,
		drawtype = "nodebox",
		paramtype = "light",
		paramtype2 = "facedir",
		light_source = light,
		tiles = {tile},
		use_texture_alpha = "blend",
		node_box = {
			type = "fixed",
			fixed = {
				{-0.12, -0.5, -0.12, 0.12, 0.35, 0.12},
				{-0.22, -0.5, -0.06, -0.05, 0.1, 0.06},
				{0.05, -0.5, -0.06, 0.22, 0.05, 0.06},
				{-0.06, 0.2, -0.06, 0.06, 0.55, 0.06},
			},
		},
		selection_box = {
			type = "fixed",
			fixed = {-0.25, -0.5, -0.25, 0.25, 0.55, 0.25},
		},
		groups = {cracky = 3, oddly_breakable_by_hand = 2},
		is_ground_content = false,
		sunlight_propagates = true,
	})
end

register_crystal("crystal_blue", "Blue Crystal", "st_crystal_blue.png", 8)
register_crystal("crystal_purple", "Purple Crystal", "st_crystal_purple.png", 7)
register_crystal("crystal_cyan", "Cyan Crystal", "st_crystal_cyan.png", 9)

core.register_node("spire_tunnel:gem_floor", {
	description = "Gem-Inlaid Floor",
	tiles = {"st_gem_floor.png"},
	light_source = 2,
	groups = {cracky = 2},
})

core.register_node("spire_tunnel:stained_glass", {
	description = "Stained Glass",
	drawtype = "glasslike",
	tiles = {"st_glass.png"},
	paramtype = "light",
	sunlight_propagates = true,
	use_texture_alpha = "blend",
	light_source = 4,
	is_ground_content = false,
	groups = {cracky = 3, oddly_breakable_by_hand = 2},
})

core.register_node("spire_tunnel:lantern", {
	description = "Spire Lantern",
	drawtype = "nodebox",
	paramtype = "light",
	light_source = core.LIGHT_MAX - 2,
	tiles = {"st_lantern.png", "st_gold_trim.png"},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.2, -0.5, -0.2, 0.2, -0.15, 0.2},
			{-0.15, -0.15, -0.15, 0.15, 0.25, 0.15},
			{-0.08, 0.25, -0.08, 0.08, 0.45, 0.08},
		},
	},
	groups = {cracky = 2, oddly_breakable_by_hand = 2},
	is_ground_content = false,
	sunlight_propagates = true,
})

core.register_node("spire_tunnel:vine", {
	description = "Hanging Vine",
	drawtype = "plantlike",
	waving = 1,
	tiles = {"st_vine.png"},
	inventory_image = "st_vine.png",
	paramtype = "light",
	sunlight_propagates = true,
	walkable = false,
	buildable_to = true,
	climbable = true,
	groups = {snappy = 3, flora = 1, attached_node = 1},
	selection_box = {
		type = "fixed",
		fixed = {-0.3, -0.5, -0.3, 0.3, 0.5, 0.3},
	},
})

core.register_node("spire_tunnel:mountain_blossom", {
	description = "Mountain Blossom",
	drawtype = "plantlike",
	waving = 1,
	tiles = {"st_flower.png"},
	inventory_image = "st_flower.png",
	paramtype = "light",
	sunlight_propagates = true,
	walkable = false,
	buildable_to = true,
	groups = {snappy = 3, flora = 1, attached_node = 1},
	selection_box = {
		type = "fixed",
		fixed = {-0.25, -0.5, -0.25, 0.25, 0.2, 0.25},
	},
})

core.register_node("spire_tunnel:pillar", {
	description = "Carved Pillar",
	drawtype = "nodebox",
	paramtype = "light",
	tiles = {"st_carved.png", "st_marble.png"},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.3, -0.5, -0.3, 0.3, 0.5, 0.3},
			{-0.4, -0.5, -0.4, 0.4, -0.3, 0.4},
			{-0.4, 0.3, -0.4, 0.4, 0.5, 0.4},
		},
	},
	groups = {cracky = 2},
	is_ground_content = false,
})

core.register_node("spire_tunnel:arch_keystone", {
	description = "Arch Keystone",
	tiles = {"st_gold_trim.png", "st_carved.png"},
	groups = {cracky = 2},
})

core.register_node("spire_tunnel:window_frame", {
	description = "View Window Frame",
	drawtype = "nodebox",
	paramtype = "light",
	tiles = {"st_carved.png", "st_glass.png"},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.5, -0.5, -0.1, 0.5, 0.5, 0.1},
		},
	},
	use_texture_alpha = "blend",
	groups = {cracky = 2},
	is_ground_content = false,
	sunlight_propagates = true,
})

--------------------------------------------------------------------
-- Spire + spiral tunnel geometry
--------------------------------------------------------------------

local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local MODPATH = core.get_modpath("spire_tunnel")
local layout = dofile(MODPATH .. DIR_DELIM .. "layout.lua")
local GROUND_Y = layout.GROUND_Y
local SPIRAL_START_Y = layout.SPIRAL_START_Y
local spiral_center = layout.spiral_center

-- New chunks are written and lit in the mapgen environment (mapgen.lua), on the
-- emerge thread.
core.register_mapgen_script(MODPATH .. DIR_DELIM .. "mapgen.lua")
mapgen_box.register_liquid_update(layout)

--------------------------------------------------------------------
-- Player setup
--------------------------------------------------------------------

-- Spawn on the open terrace looking at the mountain entrance
local entrance0 = spiral_center(SPIRAL_START_Y)
local SPAWN = {
	x = math.floor(entrance0.x + 10),
	y = GROUND_Y + 2,
	z = math.floor(entrance0.z + 0.5),
}

core.settings:set("static_spawnpoint",
	SPAWN.x .. "," .. SPAWN.y .. "," .. SPAWN.z)
if core.set_mapgen_setting then
	core.set_mapgen_setting("mg_name", "singlenode", true)
end

local starter_items = {
	"spire_tunnel:path 64",
	"spire_tunnel:moss_stone 64",
	"spire_tunnel:carved_stone 48",
	"spire_tunnel:spire_brick 48",
	"spire_tunnel:marble 32",
	"spire_tunnel:obsidian 16",
	"spire_tunnel:gem_floor 32",
	"spire_tunnel:gold_trim 24",
	"spire_tunnel:rune_block 16",
	"spire_tunnel:stained_glass 24",
	"spire_tunnel:lantern 16",
	"spire_tunnel:crystal_blue 12",
	"spire_tunnel:crystal_purple 12",
	"spire_tunnel:crystal_cyan 12",
	"spire_tunnel:pillar 16",
	"spire_tunnel:vine 24",
	"spire_tunnel:mountain_blossom 16",
	"spire_tunnel:window_frame 12",
	"spire_tunnel:arch_keystone 8",
	"spire_tunnel:basalt 32",
	"spire_tunnel:snow 16",
}

core.register_on_newplayer(function(player)
	player:set_pos(SPAWN)
	local inv = player:get_inventory()
	for _, stack in ipairs(starter_items) do
		inv:add_item("main", stack)
	end
	core.chat_send_player(player:get_player_name(),
		"Welcome to the Spire! Follow the stone path into the spiral tunnel. "
		.. "Galleries open at each turn; the summit shrine waits at the peak. "
		.. "Use crystals, runes, marble, and lanterns from your inventory to "
		.. "beautify the mountain.")
end)

core.register_on_joinplayer(function(player)
	-- Hint once per session via chat if they spawn mid-air / wrong game world
	core.after(1, function()
		if player and player:is_player() then
			local pos = player:get_pos()
			if pos and pos.y < GROUND_Y - 5 then
				player:set_pos(SPAWN)
			end
		end
	end)
end)
