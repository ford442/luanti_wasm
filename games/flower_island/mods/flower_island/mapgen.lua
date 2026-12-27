-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- The island in the mapgen environment: each new chunk is written and lit on
-- the emerge thread. See layout.lua.
local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local layout = dofile(core.get_modpath("flower_island") .. DIR_DELIM .. "layout.lua")
local SURFACE_Y = layout.SURFACE_Y
local WATER_Y = layout.WATER_Y

local ISLAND_R = 20
local BEACH_R = 16

-- Six-petal flower in XZ, plus a short stem pointing -Z.
local function plant_at(x, z)
	local r2 = x * x + z * z
	if r2 <= 4 then
		return "center"
	end
	-- Stem
	if math.abs(x) <= 1 and z <= -3 and z >= -11 then
		return "stem"
	end
	local r = math.sqrt(r2)
	if r < 3 or r > 12 then
		return nil
	end
	local ang = math.atan2(z, x)
	-- Rose curve: petals where cos(6 * angle) is high
	local petal = 4 + 8 * math.max(0, math.cos(6 * ang))
	if r <= petal then
		return "petal"
	end
	return nil
end

local function generate(data, area, minp, maxp)
	local c_air = core.get_content_id("air")
	local c_stone = core.get_content_id("flower_island:stone")
	local c_dirt = core.get_content_id("flower_island:dirt")
	local c_grass = core.get_content_id("flower_island:dirt_with_grass")
	local c_sand = core.get_content_id("flower_island:sand")
	local c_water = core.get_content_id("flower_island:water")
	local c_plant = core.get_content_id("flower_island:plant")
	local c_blossom = core.get_content_id("flower_island:blossom")

	for z = minp.z, maxp.z do
		for x = minp.x, maxp.x do
			local dist = math.sqrt(x * x + z * z)
			local on_island = dist <= ISLAND_R
			for y = minp.y, maxp.y do
				local vi = area:index(x, y, z)
				if on_island then
					if y < SURFACE_Y - 3 then
						data[vi] = c_stone
					elseif y < SURFACE_Y then
						data[vi] = (dist > BEACH_R) and c_sand or c_dirt
					elseif y == SURFACE_Y then
						data[vi] = (dist > BEACH_R) and c_sand or c_grass
					elseif y == SURFACE_Y + 1 and dist <= BEACH_R then
						local kind = plant_at(x, z)
						if kind == "center" then
							data[vi] = c_blossom
						elseif kind == "petal" or kind == "stem" then
							data[vi] = c_plant
						else
							data[vi] = c_air
						end
					elseif y <= WATER_Y then
						data[vi] = c_water
					else
						data[vi] = c_air
					end
				else
					if y <= WATER_Y then
						data[vi] = c_water
					else
						data[vi] = c_air
					end
				end
			end
		end
	end
end

mapgen_box.register_generator(layout, {generate = generate})
