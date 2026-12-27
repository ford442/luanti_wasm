-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- The park in the mapgen environment: each new chunk is written and lit on the
-- emerge thread. See layout.lua.
local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local layout = dofile(core.get_modpath("log_ride") .. DIR_DELIM .. "layout.lua")
local PATHS = layout.PATHS
local GROUND_Y = layout.GROUND_Y
local WATER_Y = layout.WATER_Y
local GEN_MIN = layout.GEN_MIN
local GEN_MAX = layout.GEN_MAX

local function facedir_from_dir(dx, dz)
	if math.abs(dx) > math.abs(dz) then
		return dx >= 0 and 1 or 3
	end
	return dz >= 0 and 0 or 2
end

local FLUME_CELLS = {}
do
	local path = PATHS.jungle_flume
	local seen = {}
	for i = 1, #path - 1 do
		local p = path[i]
		local n = path[i + 1]
		local gx = math.floor(p.x + 0.5)
		local gy = math.floor(p.y + 0.5)
		local gz = math.floor(p.z + 0.5)
		local key = gx .. "," .. gy .. "," .. gz
		if not seen[key] then
			seen[key] = true
			local dx = n.x - p.x
			local dy = n.y - p.y
			local dz = n.z - p.z
			local kind = "straight"
			if math.abs(dy) > 0.3 then
				kind = "ramp"
			elseif i > 2 then
				local prev = path[i - 1]
				local d1x, d1z = p.x - prev.x, p.z - prev.z
				local d2x, d2z = n.x - p.x, n.z - p.z
				local cross = d1x * d2z - d1z * d2x
				if math.abs(cross) > 0.2 then
					kind = "curve"
				end
			end
			FLUME_CELLS[#FLUME_CELLS + 1] = {
				x = gx, y = gy, z = gz,
				kind = kind,
				param2 = facedir_from_dir(dx, dz),
			}
		end
	end
end

-- Splash pool center
local POOL_C = {x = -8, z = 12}
local POOL_R = 5

local function generate(data, area, minp, maxp, param2_data)
	local c_air = core.get_content_id("air")
	local c_stone = core.get_content_id("log_ride:stone")
	local c_dirt = core.get_content_id("log_ride:dirt")
	local c_grass = core.get_content_id("log_ride:dirt_with_grass")
	local c_sand = core.get_content_id("log_ride:sand")
	local c_water = core.get_content_id("log_ride:water")
	local c_tree = core.get_content_id("log_ride:tree")
	local c_leaves = core.get_content_id("log_ride:leaves")
	local c_dock = core.get_content_id("log_ride:dock")
	local c_support = core.get_content_id("log_ride:support")
	local c_splash = core.get_content_id("log_ride:splash")
	local c_floor = core.get_content_id("log_ride:flume_floor")
	local c_wall = core.get_content_id("log_ride:flume_wall")
	local c_channel = core.get_content_id("log_ride:channel_water")
	local c_station = core.get_content_id("log_ride:station")

	for z = minp.z, maxp.z do
		for x = minp.x, maxp.x do
			local in_park = x >= GEN_MIN.x and x <= GEN_MAX.x
				and z >= GEN_MIN.z and z <= GEN_MAX.z
			local pdx = x - POOL_C.x
			local pdz = z - POOL_C.z
			local in_pool = (pdx * pdx + pdz * pdz) <= (POOL_R * POOL_R)
			for y = minp.y, maxp.y do
				local vi = area:index(x, y, z)
				if in_park then
					if in_pool then
						-- Deeper splash pool so water is obvious
						if y < GROUND_Y - 3 then
							data[vi] = c_stone
						elseif y < GROUND_Y - 2 then
							data[vi] = c_sand
						elseif y <= GROUND_Y + 1 then
							data[vi] = c_water
						else
							data[vi] = c_air
						end
					else
						if y < GROUND_Y - 2 then
							data[vi] = c_stone
						elseif y < GROUND_Y then
							data[vi] = c_dirt
						elseif y == GROUND_Y then
							data[vi] = c_grass
						else
							data[vi] = c_air
						end
					end
				else
					if y <= WATER_Y then
						data[vi] = c_water
					elseif y < GROUND_Y then
						data[vi] = c_stone
					else
						data[vi] = c_air
					end
				end
			end
		end
	end

	-- Simple jungle trees (deterministic pseudo-random from position)
	local function hash2(x, z)
		return (x * 73856093 + z * 19349663) % 1000
	end

	for z = minp.z, maxp.z do
		for x = minp.x, maxp.x do
			if x >= GEN_MIN.x and x <= GEN_MAX.x
				and z >= GEN_MIN.z and z <= GEN_MAX.z then
				local h = hash2(x, z)
				local pdx = x - POOL_C.x
				local pdz = z - POOL_C.z
				local in_pool = (pdx * pdx + pdz * pdz) <= ((POOL_R + 2) * (POOL_R + 2))
				local near_dock = math.abs(x) <= 4 and math.abs(z) <= 4
				if h < 18 and not in_pool and not near_dock then
					local trunk_h = 4 + (h % 3)
					for ty = GROUND_Y + 1, GROUND_Y + trunk_h do
						if ty >= minp.y and ty <= maxp.y then
							data[area:index(x, ty, z)] = c_tree
						end
					end
					local top = GROUND_Y + trunk_h
					for ly = top - 1, top + 2 do
						for lx = x - 2, x + 2 do
							for lz = z - 2, z + 2 do
								if lx >= minp.x and lx <= maxp.x
									and ly >= minp.y and ly <= maxp.y
									and lz >= minp.z and lz <= maxp.z then
									local dx = lx - x
									local dy = ly - top
									local dz = lz - z
									if dx * dx + dy * dy + dz * dz <= 6 then
										local vi = area:index(lx, ly, lz)
										if data[vi] == c_air then
											data[vi] = c_leaves
										end
									end
								end
							end
						end
					end
				end
			end
		end
	end

	-- Boarding dock
	for z = -2, 3 do
		for x = -3, 3 do
			local y = GROUND_Y
			if x >= minp.x and x <= maxp.x
				and y >= minp.y and y <= maxp.y
				and z >= minp.z and z <= maxp.z then
				data[area:index(x, y, z)] = c_dock
			end
			if math.abs(x) == 3 or z == -2 then
				local wy = GROUND_Y + 1
				if x >= minp.x and x <= maxp.x
					and wy >= minp.y and wy <= maxp.y
					and z >= minp.z and z <= maxp.z
					and not (z == 3) then
					-- low railing posts
					if (x + z) % 2 == 0 then
						data[area:index(x, wy, z)] = c_support
					end
				end
			end
		end
	end

	if 0 >= minp.x and 0 <= maxp.x
		and (GROUND_Y + 1) >= minp.y and (GROUND_Y + 1) <= maxp.y
		and (-1) >= minp.z and (-1) <= maxp.z then
		data[area:index(0, GROUND_Y + 1, -1)] = c_station
	end

	-- Splash pads around pool edge
	for z = POOL_C.z - POOL_R - 1, POOL_C.z + POOL_R + 1 do
		for x = POOL_C.x - POOL_R - 1, POOL_C.x + POOL_R + 1 do
			local pdx = x - POOL_C.x
			local pdz = z - POOL_C.z
			local r2 = pdx * pdx + pdz * pdz
			if r2 >= (POOL_R * POOL_R) and r2 <= (POOL_R + 1) * (POOL_R + 1) then
				local y = GROUND_Y + 1
				if x >= minp.x and x <= maxp.x
					and y >= minp.y and y <= maxp.y
					and z >= minp.z and z <= maxp.z then
					data[area:index(x, y, z)] = c_splash
				end
			end
		end
	end

	-- Flume: wooden floor + side walls + real channel water on top
	-- Wall offsets relative to travel facedir (perpendicular)
	local function wall_offsets(param2)
		if param2 == 0 or param2 == 2 then
			return {{-1, 0}, {1, 0}} -- travel along Z → walls on ±X
		end
		return {{0, -1}, {0, 1}} -- travel along X → walls on ±Z
	end

	for _, cell in ipairs(FLUME_CELLS) do
		local x, y, z = cell.x, cell.y, cell.z
		local p2 = cell.param2

		-- Clear air above the channel so the boat can pass
		for dy = 0, 2 do
			local ay = y + dy
			if x >= minp.x and x <= maxp.x
				and ay >= minp.y and ay <= maxp.y
				and z >= minp.z and z <= maxp.z then
				data[area:index(x, ay, z)] = c_air
			end
		end

		-- Floor under the water line
		local fy = y
		if x >= minp.x and x <= maxp.x
			and fy >= minp.y and fy <= maxp.y
			and z >= minp.z and z <= maxp.z then
			local vi = area:index(x, fy, z)
			data[vi] = c_floor
			param2_data[vi] = p2
		end

		-- Real water sitting in the trough (boat floats here)
		local wy = y + 1
		if x >= minp.x and x <= maxp.x
			and wy >= minp.y and wy <= maxp.y
			and z >= minp.z and z <= maxp.z then
			data[area:index(x, wy, z)] = c_channel
		end

		-- Side walls
		for _, off in ipairs(wall_offsets(p2)) do
			local wx, wz = x + off[1], z + off[2]
			for dy = 0, 1 do
				local wy2 = y + dy
				if wx >= minp.x and wx <= maxp.x
					and wy2 >= minp.y and wy2 <= maxp.y
					and wz >= minp.z and wz <= maxp.z then
					local vi = area:index(wx, wy2, wz)
					data[vi] = c_wall
					param2_data[vi] = p2
				end
			end
		end

		-- Supports under elevated sections
		if y > GROUND_Y + 1 then
			for sy = y - 1, GROUND_Y + 1, -1 do
				if x >= minp.x and x <= maxp.x
					and sy >= minp.y and sy <= maxp.y
					and z >= minp.z and z <= maxp.z
					and (x + z + y) % 2 == 0 then
					local vi = area:index(x, sy, z)
					if data[vi] == c_air then
						data[vi] = c_support
					end
				end
			end
		end
	end

	-- Widen pool a bit more and ensure water surface is continuous at exit
	for z = POOL_C.z - POOL_R, POOL_C.z + POOL_R do
		for x = POOL_C.x - POOL_R, POOL_C.x + POOL_R do
			local pdx = x - POOL_C.x
			local pdz = z - POOL_C.z
			if pdx * pdx + pdz * pdz <= POOL_R * POOL_R then
				for y = GROUND_Y - 1, GROUND_Y + 1 do
					if x >= minp.x and x <= maxp.x
						and y >= minp.y and y <= maxp.y
						and z >= minp.z and z <= maxp.z then
						data[area:index(x, y, z)] = c_water
					end
				end
			end
		end
	end
end

mapgen_box.register_generator(layout, {param2 = true, generate = generate})
