-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Log Ride: wooden flume segments, rideable log boats, jungle waterslide map.

core.register_alias("mapgen_singlenode", "air")
core.register_alias("mapgen_stone", "log_ride:stone")
core.register_alias("mapgen_water_source", "log_ride:water")
core.register_alias("mapgen_river_water_source", "log_ride:water")
core.register_alias("mapgen_dirt", "log_ride:dirt")
core.register_alias("mapgen_dirt_with_grass", "log_ride:dirt_with_grass")
core.register_alias("mapgen_sand", "log_ride:sand")

-- The waypoints and what generation stamps are in layout.lua, shared with
-- mapgen.lua.
local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local MODPATH = core.get_modpath("log_ride")
local layout = dofile(MODPATH .. DIR_DELIM .. "layout.lua")
local PATHS = layout.PATHS
local GROUND_Y = layout.GROUND_Y

--------------------------------------------------------------------
-- Terrain
--------------------------------------------------------------------

core.register_node("log_ride:stone", {
	description = "Stone",
	tiles = {"lr_stone.png"},
	groups = {cracky = 3},
})

core.register_node("log_ride:dirt", {
	description = "Dirt",
	tiles = {"lr_dirt.png"},
	groups = {crumbly = 3, soil = 1},
})

core.register_node("log_ride:dirt_with_grass", {
	description = "Dirt with Grass",
	tiles = {
		"lr_grass.png",
		"lr_dirt.png",
		{name = "default_grass_side.png", tileable_vertical = false},
	},
	groups = {crumbly = 3, soil = 1},
})

core.register_node("log_ride:sand", {
	description = "Sand",
	tiles = {"default_sand.png"},
	groups = {crumbly = 3},
})

core.register_node("log_ride:water", {
	description = "Water",
	drawtype = "liquid",
	waving = 3,
	tiles = {
		{name = "lr_water.png", animation = {
			type = "vertical_frames", aspect_w = 16, aspect_h = 16, length = 2.0,
		}},
	},
	special_tiles = {
		{name = "lr_water.png", backface_culling = false},
		{name = "lr_water.png", backface_culling = true},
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
	liquid_alternative_source = "log_ride:water",
	liquid_alternative_flowing = "log_ride:water",
	liquid_viscosity = 1,
	liquid_renewable = false,
	liquid_range = 0,
	post_effect_color = {a = 80, r = 40, g = 90, b = 160},
	groups = {water = 3, liquid = 3, cools_lava = 1},
})

-- Shallow channel water: no drowning so boats/players float safely
core.register_node("log_ride:channel_water", {
	description = "Channel Water",
	drawtype = "liquid",
	waving = 3,
	tiles = {
		{name = "lr_water.png", animation = {
			type = "vertical_frames", aspect_w = 16, aspect_h = 16, length = 1.5,
		}},
	},
	special_tiles = {
		{name = "lr_water.png", backface_culling = false},
		{name = "lr_water.png", backface_culling = true},
	},
	use_texture_alpha = "blend",
	paramtype = "light",
	walkable = false,
	pointable = false,
	diggable = false,
	buildable_to = true,
	is_ground_content = false,
	drowning = 0,
	liquidtype = "source",
	liquid_alternative_source = "log_ride:channel_water",
	liquid_alternative_flowing = "log_ride:channel_water",
	liquid_viscosity = 0,
	liquid_renewable = false,
	liquid_range = 0,
	post_effect_color = {a = 50, r = 50, g = 120, b = 180},
	groups = {water = 3, liquid = 3, cools_lava = 1},
})

core.register_node("log_ride:leaves", {
	description = "Jungle Leaves",
	drawtype = "allfaces_optional",
	tiles = {"lr_leaf.png"},
	paramtype = "light",
	is_ground_content = false,
	groups = {snappy = 3},
})

core.register_node("log_ride:tree", {
	description = "Jungle Tree",
	tiles = {"default_tree_top.png", "default_tree_top.png", "default_tree.png"},
	paramtype2 = "facedir",
	is_ground_content = false,
	groups = {choppy = 2, oddly_breakable_by_hand = 1, tree = 1},
})

--------------------------------------------------------------------
-- Flume / track segments
--------------------------------------------------------------------

local flume_groups = {
	choppy = 2,
	oddly_breakable_by_hand = 1,
	lr_flume = 1,
}

-- Wooden trough floor (water sits on top as a separate node in mapgen)
core.register_node("log_ride:flume_floor", {
	description = "Flume Floor",
	drawtype = "nodebox",
	paramtype = "light",
	paramtype2 = "facedir",
	tiles = {"lr_wood_dark.png", "lr_wood.png", "lr_flume.png"},
	node_box = {
		type = "fixed",
		fixed = {-0.5, -0.5, -0.5, 0.5, -0.15, 0.5},
	},
	selection_box = {
		type = "fixed",
		fixed = {-0.5, -0.5, -0.5, 0.5, -0.15, 0.5},
	},
	groups = flume_groups,
	is_ground_content = false,
})

-- Side wall for the channel
core.register_node("log_ride:flume_wall", {
	description = "Flume Wall",
	drawtype = "nodebox",
	paramtype = "light",
	paramtype2 = "facedir",
	tiles = {"lr_wood.png", "lr_wood_dark.png", "lr_flume.png"},
	node_box = {
		type = "fixed",
		fixed = {-0.5, -0.5, -0.5, 0.5, 0.45, 0.5},
	},
	groups = flume_groups,
	is_ground_content = false,
})

-- Full U-shaped segment for player building (floor + walls; place water on top)
local flume_box = {
	type = "fixed",
	fixed = {
		{-0.5, -0.5, -0.5, 0.5, -0.2, 0.5}, -- floor
		{-0.5, -0.2, -0.5, -0.28, 0.4, 0.5}, -- left wall
		{0.28, -0.2, -0.5, 0.5, 0.4, 0.5}, -- right wall
	},
}

core.register_node("log_ride:flume_straight", {
	description = "Flume Segment (Straight) — place channel water on top",
	drawtype = "nodebox",
	paramtype = "light",
	paramtype2 = "facedir",
	tiles = {
		"lr_water.png",
		"lr_wood_dark.png",
		"lr_flume.png",
	},
	node_box = flume_box,
	selection_box = flume_box,
	groups = flume_groups,
	is_ground_content = false,
})

core.register_node("log_ride:flume_curve", {
	description = "Flume Segment (Curve)",
	drawtype = "nodebox",
	paramtype = "light",
	paramtype2 = "facedir",
	tiles = {"lr_water.png", "lr_wood_dark.png", "lr_flume.png"},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.5, -0.5, -0.5, 0.5, -0.2, 0.15},
			{-0.15, -0.5, -0.5, 0.5, -0.2, 0.5},
			{-0.5, -0.2, -0.5, -0.28, 0.4, 0.15},
			{0.28, -0.2, -0.5, 0.5, 0.4, 0.15},
			{-0.15, -0.2, 0.28, 0.5, 0.4, 0.5},
			{-0.15, -0.2, -0.5, 0.15, 0.4, -0.28},
		},
	},
	groups = flume_groups,
	is_ground_content = false,
})

core.register_node("log_ride:flume_ramp", {
	description = "Flume Segment (Ramp / Drop)",
	drawtype = "nodebox",
	paramtype = "light",
	paramtype2 = "facedir",
	tiles = {"lr_water.png", "lr_wood_dark.png", "lr_flume.png"},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.5, -0.5, -0.5, 0.5, -0.15, -0.1},
			{-0.5, -0.35, -0.1, 0.5, 0.0, 0.2},
			{-0.5, -0.2, 0.2, 0.5, 0.2, 0.5},
			{-0.5, -0.15, -0.5, -0.28, 0.3, -0.1},
			{0.28, -0.15, -0.5, 0.5, 0.3, -0.1},
			{-0.5, 0.2, 0.2, -0.28, 0.55, 0.5},
			{0.28, 0.2, 0.2, 0.5, 0.55, 0.5},
		},
	},
	groups = flume_groups,
	is_ground_content = false,
})

core.register_node("log_ride:splash", {
	description = "Splash Pad",
	drawtype = "nodebox",
	paramtype = "light",
	tiles = {"lr_splash.png", "lr_wood.png"},
	use_texture_alpha = "blend",
	walkable = false,
	node_box = {
		type = "fixed",
		fixed = {-0.5, -0.5, -0.5, 0.5, -0.35, 0.5},
	},
	groups = {choppy = 3, oddly_breakable_by_hand = 1},
	is_ground_content = false,
})

core.register_node("log_ride:dock", {
	description = "Boarding Dock",
	tiles = {"lr_dock.png", "lr_wood_dark.png"},
	groups = {choppy = 2, oddly_breakable_by_hand = 1},
})

core.register_node("log_ride:support", {
	description = "Flume Support",
	drawtype = "nodebox",
	paramtype = "light",
	tiles = {"lr_wood_dark.png"},
	node_box = {
		type = "fixed",
		fixed = {
			{-0.12, -0.5, -0.12, 0.12, 0.5, 0.12},
			{-0.3, 0.35, -0.3, 0.3, 0.5, 0.3},
		},
	},
	groups = {choppy = 2, oddly_breakable_by_hand = 1},
	is_ground_content = false,
	sunlight_propagates = true,
})

core.register_node("log_ride:station", {
	description = "Log Ride Station (spawn boat on right-click)",
	tiles = {
		"lr_dock.png",
		"lr_wood_dark.png",
		"lr_wood.png",
	},
	groups = {choppy = 2},
	on_rightclick = function(pos, _node, clicker)
		if not clicker or not clicker:is_player() then
			return
		end
		local boat_pos = vector.add(pos, {x = 0, y = 0.8, z = 2})
		local obj = core.add_entity(boat_pos, "log_ride:log_boat")
		if obj then
			local ent = obj:get_luaentity()
			if ent then
				ent:set_path("jungle_flume", 1)
			end
			core.chat_send_player(clicker:get_player_name(),
				"Log boat ready! Right-click it to ride the flume.")
		end
	end,
})

--------------------------------------------------------------------
-- Log boat entity
--------------------------------------------------------------------

-- Slightly slower than the coaster; "faster" on drops via pitch boost optional
local BOAT_SPEED = 5.5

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

core.register_entity("log_ride:log_boat", {
	initial_properties = {
		physical = false,
		collide_with_objects = false,
		collisionbox = {-0.55, -0.25, -0.9, 0.55, 0.55, 0.9},
		selectionbox = {-0.55, -0.25, -0.9, 0.55, 0.55, 0.9},
		visual = "cube",
		visual_size = {x = 1.0, y = 0.5, z = 1.6},
		textures = {
			"lr_log.png",
			"lr_log.png",
			"lr_log_end.png",
			"lr_log_end.png",
			"lr_log.png",
			"lr_log.png",
		},
		static_save = true,
	},

	_path_name = "jungle_flume",
	_index = 1,
	_progress = 0,
	_rider = nil,
	_bob = 0,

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
			clicker:set_pos({x = pos.x + 1.4, y = pos.y + 0.6, z = pos.z})
			if self._rider == name then
				self._rider = nil
			end
			core.chat_send_player(name, "You hopped off the log.")
			return
		end
		if self._rider and self._rider ~= name then
			core.chat_send_player(name, "That log is full.")
			return
		end
		clicker:set_attach(self.object, "", {x = 0, y = 3, z = 0}, {x = 0, y = 0, z = 0})
		clicker:set_eye_offset({x = 0, y = -2, z = 0}, {x = 0, y = -2, z = 0})
		self._rider = name
		core.chat_send_player(name, "Hold on! Right-click again to get off.")
	end,

	on_step = function(self, dtime, _moveresult)
		local path = PATHS[self._path_name]
		if not path or #path < 2 then
			return
		end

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
		local dir = vector.direction(a, b)
		-- Speed up on drops, slow on climbs
		local speed = BOAT_SPEED
		if dir.y < -0.15 then
			speed = BOAT_SPEED * 1.7
		elseif dir.y > 0.15 then
			speed = BOAT_SPEED * 0.55
		end

		local seg_len = math.max(0.05, vector.distance(a, b))
		self._progress = self._progress + (speed * dtime) / seg_len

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
			dir = vector.direction(a, b)
		end

		local t = self._progress
		self._bob = (self._bob or 0) + dtime * 3.2
		local bob = math.sin(self._bob) * 0.08
		local pos = {
			x = a.x + (b.x - a.x) * t,
			-- Sit slightly above water surface and bob
			y = a.y + (b.y - a.y) * t + 0.35 + bob,
			z = a.z + (b.z - a.z) * t,
		}
		if vector.length(dir) < 1e-4 then
			dir = {x = 0, y = 0, z = 1}
		end
		-- Gentle roll while floating
		local roll = math.sin(self._bob * 0.7) * 0.06
		self.object:set_pos(pos)
		self.object:set_rotation({
			x = pitch_from_dir(dir) * 0.85,
			y = yaw_from_dir(dir),
			z = roll,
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
		puncher:get_inventory():add_item("main", "log_ride:log_boat_item")
	end,
})

core.register_craftitem("log_ride:log_boat_item", {
	description = "Log Boat",
	inventory_image = "lr_log.png",
	on_place = function(itemstack, placer, pointed_thing)
		if pointed_thing.type ~= "node" then
			return itemstack
		end
		local pos = vector.offset(pointed_thing.above, 0, 0.2, 0)
		local obj = core.add_entity(pos, "log_ride:log_boat")
		if obj then
			local ent = obj:get_luaentity()
			if ent then
				local path = PATHS.jungle_flume
				local best_i, best_d = 1, math.huge
				for i, p in ipairs(path) do
					local d = vector.distance(pos, p)
					if d < best_d then
						best_d = d
						best_i = i
					end
				end
				if best_d < 10 then
					ent:set_path("jungle_flume", best_i)
				else
					ent:set_path("jungle_flume", 1)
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

local SPAWN = {x = 0, y = GROUND_Y + 2, z = -4}

core.settings:set("static_spawnpoint",
	SPAWN.x .. "," .. SPAWN.y .. "," .. SPAWN.z)
if core.set_mapgen_setting then
	core.set_mapgen_setting("mg_name", "singlenode", true)
end

local starter_items = {
	"log_ride:log_boat_item 2",
	"log_ride:flume_straight 48",
	"log_ride:flume_curve 24",
	"log_ride:flume_ramp 24",
	"log_ride:flume_floor 48",
	"log_ride:flume_wall 48",
	"log_ride:channel_water 64",
	"log_ride:support 48",
	"log_ride:dock 24",
	"log_ride:splash 16",
	"log_ride:station 1",
	"log_ride:tree 16",
	"log_ride:leaves 32",
}

core.register_on_newplayer(function(player)
	player:set_pos(SPAWN)
	local inv = player:get_inventory()
	for _, stack in ipairs(starter_items) do
		inv:add_item("main", stack)
	end
	core.chat_send_player(player:get_player_name(),
		"Welcome to the Log Ride! Right-click the station block on the dock "
		.. "to spawn a log boat, then right-click the boat to ride the flume. "
		.. "Build your own channels with flume segments.")
end)

core.register_on_joinplayer(function(player)
	core.after(2, function()
		if not player or not player:is_player() then
			return
		end
		local p = {x = 0, y = 10.0, z = 2}
		local objs = core.get_objects_inside_radius(p, 50)
		for _, obj in ipairs(objs) do
			local ent = obj:get_luaentity()
			if ent and ent.name == "log_ride:log_boat" then
				return
			end
		end
		local obj = core.add_entity(p, "log_ride:log_boat")
		if obj then
			local ent = obj:get_luaentity()
			if ent then
				ent:set_path("jungle_flume", 1)
			end
		end
	end)
end)
