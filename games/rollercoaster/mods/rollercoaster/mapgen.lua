-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- The park in the mapgen environment: each new chunk is written and lit on the
-- emerge thread. See layout.lua.
local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local layout = dofile(core.get_modpath("rollercoaster") .. DIR_DELIM .. "layout.lua")
local PATHS = layout.PATHS
local GROUND_Y = layout.GROUND_Y
local WATER_Y = layout.WATER_Y
local GEN_MIN = layout.GEN_MIN
local GEN_MAX = layout.GEN_MAX

local function facedir_from_dir(dx, dz)
	-- 0 = +Z, 1 = +X, 2 = -Z, 3 = -X
	if math.abs(dx) > math.abs(dz) then
		return dx >= 0 and 1 or 3
	end
	return dz >= 0 and 0 or 2
end

-- Precompute track cell placements from path
local TRACK_CELLS = {}
do
	local path = PATHS.grand_loop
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
			if math.abs(dy) > 0.35 then
				kind = "ramp"
			elseif i > 2 then
				local prev = path[i - 1]
				local d1x, d1z = p.x - prev.x, p.z - prev.z
				local d2x, d2z = n.x - p.x, n.z - p.z
				local cross = d1x * d2z - d1z * d2x
				if math.abs(cross) > 0.25 then
					kind = "curve"
				end
			end
			TRACK_CELLS[#TRACK_CELLS + 1] = {
				x = gx, y = gy, z = gz,
				kind = kind,
				param2 = facedir_from_dir(dx, dz),
			}
		end
	end
end

local function generate(data, area, minp, maxp, param2_data)
	local c_air = core.get_content_id("air")
	local c_stone = core.get_content_id("rollercoaster:stone")
	local c_dirt = core.get_content_id("rollercoaster:dirt")
	local c_grass = core.get_content_id("rollercoaster:dirt_with_grass")
	local c_sand = core.get_content_id("rollercoaster:sand")
	local c_water = core.get_content_id("rollercoaster:water")
	local c_cobble = core.get_content_id("rollercoaster:cobble")
	local c_platform = core.get_content_id("rollercoaster:platform")
	local c_brick = core.get_content_id("rollercoaster:station_brick")
	local c_support = core.get_content_id("rollercoaster:track_support")
	local c_ornament = core.get_content_id("rollercoaster:track_ornament")
	local c_straight = core.get_content_id("rollercoaster:track_straight")
	local c_curve = core.get_content_id("rollercoaster:track_curve")
	local c_ramp = core.get_content_id("rollercoaster:track_ramp")
	local c_station = core.get_content_id("rollercoaster:station_block")

	-- Base park terrain + pond
	for z = minp.z, maxp.z do
		for x = minp.x, maxp.x do
			local in_park = x >= GEN_MIN.x and x <= GEN_MAX.x
				and z >= GEN_MIN.z and z <= GEN_MAX.z
			local pond = (x * x + (z - 8) * (z - 8)) <= 36
			for y = minp.y, maxp.y do
				local vi = area:index(x, y, z)
				if in_park then
					if y < GROUND_Y - 2 then
						data[vi] = c_stone
					elseif y < GROUND_Y then
						data[vi] = pond and c_sand or c_dirt
					elseif y == GROUND_Y then
						if pond then
							data[vi] = c_sand
						else
							data[vi] = c_grass
						end
					elseif pond and y <= WATER_Y + 1 and y > GROUND_Y then
						-- shallow decorative pond only if ground cut — skip
						data[vi] = c_air
					else
						data[vi] = c_air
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
			-- pond water on top of sand in a dip
			if in_park and pond then
				for y = math.max(minp.y, GROUND_Y - 1), math.min(maxp.y, GROUND_Y) do
					local vi = area:index(x, y, z)
					if y < GROUND_Y then
						data[vi] = c_water
					elseif y == GROUND_Y then
						data[vi] = c_water
					end
				end
			end
		end
	end

	-- Open-air station pavilion (no closed walls — room to walk and look around)
	-- Floor plaza
	for z = -8, 8 do
		for x = -8, 8 do
			local y = GROUND_Y
			if x >= minp.x and x <= maxp.x
				and y >= minp.y and y <= maxp.y
				and z >= minp.z and z <= maxp.z then
				local r2 = x * x + z * z
				if r2 <= 64 then
					data[area:index(x, y, z)] = (r2 <= 16) and c_platform or c_cobble
				end
			end
			-- Clear air above plaza so nothing boxes the player in
			for y = GROUND_Y + 1, GROUND_Y + 8 do
				if x >= minp.x and x <= maxp.x
					and y >= minp.y and y <= maxp.y
					and z >= minp.z and z <= maxp.z
					and (x * x + z * z) <= 64 then
					data[area:index(x, y, z)] = c_air
				end
			end
		end
	end

	-- Corner posts + light roof beams only (open sides)
	for _, p in ipairs({{-5, -5}, {-5, 5}, {5, -5}, {5, 5}}) do
		for y = GROUND_Y + 1, GROUND_Y + 4 do
			if p[1] >= minp.x and p[1] <= maxp.x
				and y >= minp.y and y <= maxp.y
				and p[2] >= minp.z and p[2] <= maxp.z then
				data[area:index(p[1], y, p[2])] = c_brick
			end
		end
	end
	-- Partial roof (cross beams, still open sky views)
	for x = -5, 5 do
		local y = GROUND_Y + 5
		if x >= minp.x and x <= maxp.x
			and y >= minp.y and y <= maxp.y then
			if -5 >= minp.z and -5 <= maxp.z then
				data[area:index(x, y, -5)] = c_platform
			end
			if 5 >= minp.z and 5 <= maxp.z then
				data[area:index(x, y, 5)] = c_platform
			end
		end
	end
	for z = -5, 5 do
		local y = GROUND_Y + 5
		if z >= minp.z and z <= maxp.z
			and y >= minp.y and y <= maxp.y then
			if -5 >= minp.x and -5 <= maxp.x then
				data[area:index(-5, y, z)] = c_platform
			end
			if 5 >= minp.x and 5 <= maxp.x then
				data[area:index(5, y, z)] = c_platform
			end
		end
	end

	-- Station control block on the plaza edge (not enclosing spawn)
	if 3 >= minp.x and 3 <= maxp.x
		and (GROUND_Y + 1) >= minp.y and (GROUND_Y + 1) <= maxp.y
		and (-4) >= minp.z and (-4) <= maxp.z then
		data[area:index(3, GROUND_Y + 1, -4)] = c_station
	end

	-- Wide approach path toward the track (+Z)
	for z = 0, 12 do
		for x = -2, 2 do
			local y = GROUND_Y
			if x >= minp.x and x <= maxp.x
				and y >= minp.y and y <= maxp.y
				and z >= minp.z and z <= maxp.z then
				data[area:index(x, y, z)] = c_cobble
			end
		end
	end

	-- Viewing berm south of plaza (spawn overlook)
	for z = -14, -9 do
		for x = -6, 6 do
			local y = GROUND_Y
			if x >= minp.x and x <= maxp.x
				and y >= minp.y and y <= maxp.y
				and z >= minp.z and z <= maxp.z then
				data[area:index(x, y, z)] = c_cobble
			end
			for y = GROUND_Y + 1, GROUND_Y + 6 do
				if x >= minp.x and x <= maxp.x
					and y >= minp.y and y <= maxp.y
					and z >= minp.z and z <= maxp.z then
					data[area:index(x, y, z)] = c_air
				end
			end
		end
	end

	-- Track + supports + ornaments
	for _, cell in ipairs(TRACK_CELLS) do
		local x, y, z = cell.x, cell.y, cell.z
		if x >= minp.x and x <= maxp.x
			and y >= minp.y and y <= maxp.y
			and z >= minp.z and z <= maxp.z then
			local vi = area:index(x, y, z)
			local cid = c_straight
			if cell.kind == "curve" then
				cid = c_curve
			elseif cell.kind == "ramp" then
				cid = c_ramp
			end
			data[vi] = cid
			param2_data[vi] = cell.param2
		end
		-- supports down to ground
		for sy = y - 1, GROUND_Y + 1, -1 do
			if x >= minp.x and x <= maxp.x
				and sy >= minp.y and sy <= maxp.y
				and z >= minp.z and z <= maxp.z then
				-- place support every other column for a lighter lattice
				if (x + z) % 2 == 0 then
					local vi = area:index(x, sy, z)
					if data[vi] == c_air then
						data[vi] = c_support
					end
				end
			end
		end
		-- ornaments on high peaks
		if y >= 22 and (x + z) % 3 == 0 then
			local oy = y + 1
			if x >= minp.x and x <= maxp.x
				and oy >= minp.y and oy <= maxp.y
				and z >= minp.z and z <= maxp.z then
				data[area:index(x, oy, z)] = c_ornament
			end
		end
	end
end

mapgen_box.register_generator(layout, {param2 = true, generate = generate})
