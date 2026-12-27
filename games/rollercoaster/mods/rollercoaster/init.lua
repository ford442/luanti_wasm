-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Rollercoaster Park: placeable track segments, rideable carts, ornate demo layout.

core.register_alias("mapgen_singlenode", "air")
core.register_alias("mapgen_stone", "rollercoaster:stone")
core.register_alias("mapgen_water_source", "rollercoaster:water")
core.register_alias("mapgen_river_water_source", "rollercoaster:water")
core.register_alias("mapgen_dirt", "rollercoaster:dirt")
core.register_alias("mapgen_dirt_with_grass", "rollercoaster:dirt_with_grass")
core.register_alias("mapgen_sand", "rollercoaster:sand")

-- The waypoints and what generation stamps are in layout.lua, shared with
-- mapgen.lua.
local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local MODPATH = core.get_modpath("rollercoaster")
local layout = dofile(MODPATH .. DIR_DELIM .. "layout.lua")
local PATHS = layout.PATHS
local GROUND_Y = layout.GROUND_Y

--------------------------------------------------------------------
-- Terrain nodes
--------------------------------------------------------------------

core.register_node("rollercoaster:stone", {
	description = "Stone",
	tiles = {"default_stone.png"},
	groups = {cracky = 3},
})

core.register_node("rollercoaster:dirt", {
	description = "Dirt",
	tiles = {"default_dirt.png"},
	groups = {crumbly = 3, soil = 1},
})

core.register_node("rollercoaster:dirt_with_grass", {
	description = "Dirt with Grass",
	tiles = {
		"default_grass.png",
		"default_dirt.png",
		{name = "default_grass_side.png", tileable_vertical = false},
	},
	groups = {crumbly = 3, soil = 1},
})

core.register_node("rollercoaster:sand", {
	description = "Sand",
	tiles = {"default_sand.png"},
	groups = {crumbly = 3},
})

core.register_node("rollercoaster:cobble", {
	description = "Cobble",
	tiles = {"default_cobble.png"},
	groups = {cracky = 3},
})

core.register_node("rollercoaster:water", {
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
	liquid_alternative_source = "rollercoaster:water",
	liquid_alternative_flowing = "rollercoaster:water",
	liquid_viscosity = 1,
	liquid_renewable = false,
	liquid_range = 0,
	post_effect_color = {a = 64, r = 100, g = 100, b = 200},
	groups = {water = 3, liquid = 3},
})

--------------------------------------------------------------------
-- Track segments (placeable building pieces)
--------------------------------------------------------------------

local track_box = {
	type = "fixed",
	fixed = {
		{-0.5, -0.15, -0.5, 0.5, 0.05, 0.5}, -- deck
		{-0.45, 0.05, -0.5, -0.30, 0.22, 0.5}, -- left rail
		{0.30, 0.05, -0.5, 0.45, 0.22, 0.5}, -- right rail
	},
}

local track_groups = {
	cracky = 2,
	oddly_breakable_by_hand = 1,
	rc_track = 1,
}

core.register_node("rollercoaster:track_straight", {
	description = "Coaster Track (Straight)",
	drawtype = "nodebox",
	paramtype = "light",
	paramtype2 = "facedir",
	tiles = {
		"rc_track_top.png",
		"rc_track.png",
		"rc_rail.png",
		"rc_rail.png",
		"rc_track.png",
		"rc_track.png",
	},
	node_box = track_box,
	selection_box = track_box,
	groups = track_groups,
	is_ground_content = false,
	sunlight_propagates = true,
})

core.register_node("rollercoaster:track_curve", {
	description = "Coaster Track (Curve)",
	drawtype = "nodebox",
	paramtype = "light",
	paramtype2 = "facedir",
	tiles = {
		"rc_track_top.png",
		"rc_track.png",
		"rc_rail.png",
	},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.5, -0.15, -0.5, 0.5, 0.05, 0.15},
			{-0.15, -0.15, -0.5, 0.5, 0.05, 0.5},
			{-0.45, 0.05, -0.5, -0.30, 0.22, 0.15},
			{0.30, 0.05, -0.5, 0.45, 0.22, 0.15},
			{-0.15, 0.05, 0.30, 0.5, 0.22, 0.45},
			{-0.15, 0.05, -0.45, 0.15, 0.22, -0.30},
		},
	},
	groups = track_groups,
	is_ground_content = false,
	sunlight_propagates = true,
})

core.register_node("rollercoaster:track_ramp", {
	description = "Coaster Track (Ramp)",
	drawtype = "nodebox",
	paramtype = "light",
	paramtype2 = "facedir",
	tiles = {
		"rc_track_top.png",
		"rc_track.png",
		"rc_rail.png",
	},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.5, -0.5, -0.5, 0.5, -0.20, -0.15},
			{-0.5, -0.35, -0.15, 0.5, -0.05, 0.15},
			{-0.5, -0.15, 0.15, 0.5, 0.15, 0.5},
			{-0.45, -0.20, -0.5, -0.30, 0.0, -0.15},
			{0.30, -0.20, -0.5, 0.45, 0.0, -0.15},
			{-0.45, 0.15, 0.15, -0.30, 0.35, 0.5},
			{0.30, 0.15, 0.15, 0.45, 0.35, 0.5},
		},
	},
	groups = track_groups,
	is_ground_content = false,
	sunlight_propagates = true,
})

core.register_node("rollercoaster:track_support", {
	description = "Track Support",
	drawtype = "nodebox",
	paramtype = "light",
	tiles = {"rc_support.png"},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.15, -0.5, -0.15, 0.15, 0.5, 0.15},
			{-0.35, 0.35, -0.35, 0.35, 0.5, 0.35},
		},
	},
	groups = {cracky = 2, oddly_breakable_by_hand = 1},
	is_ground_content = false,
	sunlight_propagates = true,
})

core.register_node("rollercoaster:track_ornament", {
	description = "Ornate Track Filigree",
	drawtype = "nodebox",
	paramtype = "light",
	light_source = 6,
	tiles = {"rc_ornament.png", "rc_gold.png"},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.08, -0.5, -0.08, 0.08, 0.55, 0.08},
			{-0.35, 0.35, -0.08, 0.35, 0.5, 0.08},
			{-0.08, 0.35, -0.35, 0.08, 0.5, 0.35},
			{-0.2, 0.5, -0.2, 0.2, 0.7, 0.2},
		},
	},
	groups = {cracky = 2, oddly_breakable_by_hand = 1},
	is_ground_content = false,
	sunlight_propagates = true,
})

core.register_node("rollercoaster:station_brick", {
	description = "Station Brick",
	tiles = {"rc_brick.png"},
	groups = {cracky = 2},
})

core.register_node("rollercoaster:platform", {
	description = "Station Platform",
	tiles = {"rc_platform.png"},
	groups = {cracky = 2},
})

core.register_node("rollercoaster:station_block", {
	description = "Coaster Station (spawn cart on right-click)",
	tiles = {
		"rc_station.png",
		"rc_brick.png",
		"rc_gold.png",
		"rc_gold.png",
		"rc_station.png",
		"rc_station.png",
	},
	groups = {cracky = 2},
	on_rightclick = function(pos, _node, clicker)
		if not clicker or not clicker:is_player() then
			return
		end
		local cart_pos = vector.add(pos, {x = 0, y = 1.2, z = 2})
		local obj = core.add_entity(cart_pos, "rollercoaster:cart")
		if obj then
			local ent = obj:get_luaentity()
			if ent then
				ent:set_path("grand_loop", 1)
			end
			core.chat_send_player(clicker:get_player_name(),
				"Cart ready! Right-click it to board.")
		end
	end,
})

--------------------------------------------------------------------
-- Cart entity
--------------------------------------------------------------------

local CART_SPEED = 8 -- nodes per second along path

local function yaw_from_dir(dir)
	return math.atan2(dir.z, dir.x) - math.pi / 2
end

local function pitch_from_dir(dir)
	local horiz = math.sqrt(dir.x * dir.x + dir.z * dir.z)
	if horiz < 1e-4 then
		return dir.y > 0 and -math.pi / 2 or math.pi / 2
	end
	return -math.atan2(dir.y, horiz)
end

core.register_entity("rollercoaster:cart", {
	initial_properties = {
		physical = false,
		collide_with_objects = false,
		collisionbox = {-0.45, -0.2, -0.45, 0.45, 0.7, 0.45},
		selectionbox = {-0.45, -0.2, -0.45, 0.45, 0.7, 0.45},
		visual = "cube",
		visual_size = {x = 0.9, y = 0.55, z = 1.1},
		textures = {
			"rc_cart.png", -- top
			"rc_cart_side.png", -- bottom
			"rc_cart_side.png",
			"rc_cart_side.png",
			"rc_cart.png",
			"rc_cart.png",
		},
		static_save = true,
	},

	_path_name = "grand_loop",
	_index = 1,
	_progress = 0, -- 0..1 between index and index+1
	_rider = nil,

	set_path = function(self, name, index)
		if PATHS[name] then
			self._path_name = name
			self._index = index or 1
			self._progress = 0
		end
	end,

	get_staticdata = function(self)
		return core.write_json({
			path = self._path_name,
			index = self._index,
			progress = self._progress,
		}) or ""
	end,

	on_activate = function(self, staticdata, _dtime_s)
		self.object:set_armor_groups({immortal = 1})
		if staticdata and staticdata ~= "" then
			local data = core.parse_json(staticdata)
			if data then
				self._path_name = data.path or self._path_name
				self._index = data.index or 1
				self._progress = data.progress or 0
			end
		end
	end,

	on_rightclick = function(self, clicker)
		if not clicker or not clicker:is_player() then
			return
		end
		local name = clicker:get_player_name()
		local attached = clicker:get_attach()
		if attached and attached == self.object then
			clicker:set_detach()
			clicker:set_eye_offset({x = 0, y = 0, z = 0}, {x = 0, y = 0, z = 0})
			local pos = self.object:get_pos()
			clicker:set_pos({x = pos.x + 1.2, y = pos.y + 0.5, z = pos.z})
			if self._rider == name then
				self._rider = nil
			end
			core.chat_send_player(name, "You left the cart.")
			return
		end
		if self._rider and self._rider ~= name then
			core.chat_send_player(name, "That cart is occupied.")
			return
		end
		clicker:set_attach(self.object, "", {x = 0, y = 2, z = 0}, {x = 0, y = 0, z = 0})
		clicker:set_eye_offset({x = 0, y = -4, z = 0}, {x = 0, y = -4, z = 0})
		self._rider = name
		core.chat_send_player(name, "Riding! Right-click again to get off.")
	end,

	on_step = function(self, dtime, _moveresult)
		local path = PATHS[self._path_name]
		if not path or #path < 2 then
			return
		end

		-- Drop rider reference if they disconnected or detached
		if self._rider then
			local player = core.get_player_by_name(self._rider)
			if not player or player:get_attach() ~= self.object then
				self._rider = nil
			end
		end

		local i = self._index
		if i >= #path then
			self._index = 1
			self._progress = 0
			i = 1
		end

		local a = path[i]
		local b = path[math.min(i + 1, #path)]
		local seg_len = math.max(0.05, vector.distance(a, b))
		self._progress = self._progress + (CART_SPEED * dtime) / seg_len

		while self._progress >= 1 do
			self._progress = self._progress - 1
			self._index = self._index + 1
			if self._index >= #path then
				self._index = 1
			end
			i = self._index
			a = path[i]
			b = path[math.min(i + 1, #path)]
			seg_len = math.max(0.05, vector.distance(a, b))
		end

		local t = self._progress
		local pos = {
			x = a.x + (b.x - a.x) * t,
			y = a.y + (b.y - a.y) * t,
			z = a.z + (b.z - a.z) * t,
		}
		local dir = vector.direction(a, b)
		if vector.length(dir) < 1e-4 then
			dir = {x = 0, y = 0, z = 1}
		end
		self.object:set_pos(pos)
		-- set_rotation uses radians (x=pitch, y=yaw, z=roll)
		self.object:set_rotation({
			x = pitch_from_dir(dir),
			y = yaw_from_dir(dir),
			z = 0,
		})
	end,

	on_punch = function(self, puncher)
		if not puncher or not puncher:is_player() then
			return
		end
		if self._rider then
			local player = core.get_player_by_name(self._rider)
			if player then
				player:set_detach()
				player:set_eye_offset({x = 0, y = 0, z = 0}, {x = 0, y = 0, z = 0})
			end
			self._rider = nil
		end
		self.object:remove()
		puncher:get_inventory():add_item("main", "rollercoaster:cart_item")
	end,
})

core.register_craftitem("rollercoaster:cart_item", {
	description = "Rollercoaster Cart",
	inventory_image = "rc_cart.png",
	on_place = function(itemstack, placer, pointed_thing)
		if pointed_thing.type ~= "node" then
			return itemstack
		end
		local pos = vector.offset(pointed_thing.above, 0, 0.3, 0)
		local obj = core.add_entity(pos, "rollercoaster:cart")
		if obj then
			local ent = obj:get_luaentity()
			if ent then
				-- Snap to nearest waypoint on grand_loop if nearby
				local path = PATHS.grand_loop
				local best_i, best_d = 1, math.huge
				for i, p in ipairs(path) do
					local d = vector.distance(pos, p)
					if d < best_d then
						best_d = d
						best_i = i
					end
				end
				if best_d < 8 then
					ent:set_path("grand_loop", best_i)
				else
					-- Free cart still rides grand_loop from start
					ent:set_path("grand_loop", 1)
				end
			end
			if not core.is_creative_enabled(placer:get_player_name()) then
				itemstack:take_item()
			end
		end
		return itemstack
	end,
})

-- New chunks are written and lit in the mapgen environment (mapgen.lua), on the
-- emerge thread.
core.register_mapgen_script(MODPATH .. DIR_DELIM .. "mapgen.lua")
mapgen_box.register_liquid_update(layout)

--------------------------------------------------------------------
-- Player setup
--------------------------------------------------------------------

-- Open overlook south of the plaza so the whole coaster is in view
local SPAWN = {x = 0, y = GROUND_Y + 2, z = -12}

core.settings:set("static_spawnpoint",
	SPAWN.x .. "," .. SPAWN.y .. "," .. SPAWN.z)
if core.set_mapgen_setting then
	core.set_mapgen_setting("mg_name", "singlenode", true)
end

local starter_items = {
	"rollercoaster:cart_item 2",
	"rollercoaster:track_straight 64",
	"rollercoaster:track_curve 32",
	"rollercoaster:track_ramp 32",
	"rollercoaster:track_support 64",
	"rollercoaster:track_ornament 16",
	"rollercoaster:platform 32",
	"rollercoaster:station_block 1",
}

core.register_on_newplayer(function(player)
	player:set_pos(SPAWN)
	local inv = player:get_inventory()
	for _, stack in ipairs(starter_items) do
		inv:add_item("main", stack)
	end
	core.chat_send_player(player:get_player_name(),
		"Welcome to Rollercoaster Park! Right-click the gold station block "
		.. "to spawn a cart, then right-click the cart to ride the grand loop. "
		.. "Use track segments in your inventory to build more coasters.")
end)

core.register_on_joinplayer(function(player)
	-- Ensure a demo cart exists near the station once the area is loaded
	core.after(2, function()
		if not player or not player:is_player() then
			return
		end
		local p = {x = 0, y = 11, z = 2}
		local objs = core.get_objects_inside_radius(p, 40)
		for _, obj in ipairs(objs) do
			local ent = obj:get_luaentity()
			if ent and ent.name == "rollercoaster:cart" then
				return
			end
		end
		local obj = core.add_entity(p, "rollercoaster:cart")
		if obj then
			local ent = obj:get_luaentity()
			if ent then
				ent:set_path("grand_loop", 1)
			end
		end
	end)
end)
