-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- The mountain in the mapgen environment: each new chunk is written and lit on
-- the emerge thread. See layout.lua.
local mapgen_box = dofile(core.get_builtin_path() .. "common" .. DIR_DELIM ..
	"mapgen_box.lua")
local layout = dofile(core.get_modpath("spire_tunnel") .. DIR_DELIM .. "layout.lua")
local GROUND_Y = layout.GROUND_Y
local WATER_Y = layout.WATER_Y
local SPIRE_CX = layout.SPIRE_CX
local SPIRE_CZ = layout.SPIRE_CZ
local SPIRE_BASE_R = layout.SPIRE_BASE_R
local SPIRE_TOP_Y = layout.SPIRE_TOP_Y
local SPIRE_BASE_Y = layout.SPIRE_BASE_Y
local TUNNEL_R = layout.TUNNEL_R
local LINING_R = layout.LINING_R
local SPIRAL_TURNS = layout.SPIRAL_TURNS
local SPIRAL_START_Y = layout.SPIRAL_START_Y
local SPIRAL_END_Y = layout.SPIRAL_END_Y
local spire_radius_at = layout.spire_radius_at
local spiral_angle_at = layout.spiral_angle_at
local spiral_center = layout.spiral_center

-- Precompute spiral samples once; mapgen stamps spheres around these (fast).
local SPIRAL_SAMPLES = {}
do
	for y = SPIRAL_START_Y, SPIRAL_END_Y, 0.45 do
		local c = spiral_center(y)
		local ang = spiral_angle_at(y)
		SPIRAL_SAMPLES[#SPIRAL_SAMPLES + 1] = {
			x = c.x, y = c.y, z = c.z,
			ang = ang,
			step = math.floor(ang * 4),
		}
	end
end

local function set_if_in(data, area, minp, maxp, x, y, z, cid)
	if x >= minp.x and x <= maxp.x
		and y >= minp.y and y <= maxp.y
		and z >= minp.z and z <= maxp.z then
		data[area:index(x, y, z)] = cid
	end
end

local function generate(data, area, minp, maxp)
	local c_air = core.get_content_id("air")
	local c_stone = core.get_content_id("spire_tunnel:stone")
	local c_dark = core.get_content_id("spire_tunnel:stone_dark")
	local c_basalt = core.get_content_id("spire_tunnel:basalt")
	local c_dirt = core.get_content_id("spire_tunnel:dirt")
	local c_grass = core.get_content_id("spire_tunnel:dirt_with_grass")
	local c_sand = core.get_content_id("spire_tunnel:sand")
	local c_snow = core.get_content_id("spire_tunnel:snow")
	local c_water = core.get_content_id("spire_tunnel:water")
	local c_moss = core.get_content_id("spire_tunnel:moss_stone")
	local c_path = core.get_content_id("spire_tunnel:path")
	local c_gem = core.get_content_id("spire_tunnel:gem_floor")
	local c_carved = core.get_content_id("spire_tunnel:carved_stone")
	local c_brick = core.get_content_id("spire_tunnel:spire_brick")
	local c_marble = core.get_content_id("spire_tunnel:marble")
	local c_obs = core.get_content_id("spire_tunnel:obsidian")
	local c_gold = core.get_content_id("spire_tunnel:gold_trim")
	local c_rune = core.get_content_id("spire_tunnel:rune_block")
	local c_lantern = core.get_content_id("spire_tunnel:lantern")
	local c_crystal_b = core.get_content_id("spire_tunnel:crystal_blue")
	local c_crystal_p = core.get_content_id("spire_tunnel:crystal_purple")
	local c_crystal_c = core.get_content_id("spire_tunnel:crystal_cyan")
	local c_glass = core.get_content_id("spire_tunnel:stained_glass")
	local c_pillar = core.get_content_id("spire_tunnel:pillar")
	local c_vine = core.get_content_id("spire_tunnel:vine")
	local c_flower = core.get_content_id("spire_tunnel:mountain_blossom")

	-- 1) Base terrain + solid spire (single pass, cheap)
	for z = minp.z, maxp.z do
		for x = minp.x, maxp.x do
			local dx = x - SPIRE_CX
			local dz = z - SPIRE_CZ
			local dist_xz = math.sqrt(dx * dx + dz * dz)

			for y = minp.y, maxp.y do
				local vi = area:index(x, y, z)
				local r_spire = spire_radius_at(y)
				local in_spire = dist_xz <= r_spire + 0.2 and y >= SPIRE_BASE_Y
					and y <= SPIRE_TOP_Y

				if y < GROUND_Y - 2 then
					data[vi] = c_stone
				elseif y < GROUND_Y then
					data[vi] = c_dirt
				elseif y == GROUND_Y then
					if dist_xz > SPIRE_BASE_R + 3 then
						data[vi] = c_grass
					elseif dist_xz > SPIRE_BASE_R then
						data[vi] = c_sand
					else
						data[vi] = c_stone
					end
				elseif in_spire then
					local shell = (dist_xz > r_spire - 1.2)
					local core = dist_xz < 3.0
					if shell then
						data[vi] = (y > SPIRE_TOP_Y - 8) and c_snow or c_dark
					elseif core and y > GROUND_Y + 6 then
						data[vi] = c_basalt
					else
						data[vi] = c_stone
					end
					if y >= SPIRE_TOP_Y - 6 and dist_xz > r_spire - 2.2 then
						data[vi] = c_snow
					end
				elseif y <= WATER_Y and dist_xz > SPIRE_BASE_R + 4 then
					data[vi] = c_water
				else
					data[vi] = c_air
				end
			end
		end
	end

	-- 2) Stamp spiral tunnel from samples (lining shell then hollow)
	local lining_r = LINING_R
	local hollow_r = TUNNEL_R
	local lining_r2 = lining_r * lining_r
	local hollow_r2 = hollow_r * hollow_r

	for si, s in ipairs(SPIRAL_SAMPLES) do
		local cx = math.floor(s.x + 0.5)
		local cy = math.floor(s.y + 0.5)
		local cz = math.floor(s.z + 0.5)
		-- Skip samples far outside this chunk (with radius pad)
		if not (cx + lining_r < minp.x or cx - lining_r > maxp.x
			or cy + lining_r < minp.y or cy - lining_r > maxp.y
			or cz + lining_r < minp.z or cz - lining_r > maxp.z) then

			local step = s.step
			local low = s.y < SPIRAL_START_Y + 7

			for dy = -lining_r, lining_r do
				for dx = -lining_r, lining_r do
					for dz = -lining_r, lining_r do
						local d2 = dx * dx + dy * dy + dz * dz
						if d2 <= lining_r2 then
							local x, y, z = cx + dx, cy + dy, cz + dz
							if x >= minp.x and x <= maxp.x
								and y >= minp.y and y <= maxp.y
								and z >= minp.z and z <= maxp.z then
								local vi = area:index(x, y, z)
								if d2 <= hollow_r2 then
									-- Interior: floor band vs air
									if dy <= -hollow_r + 1 then
										if step % 7 == 0 then
											data[vi] = c_gem
										elseif step % 5 == 0 then
											data[vi] = c_marble
										else
											data[vi] = c_path
										end
									else
										data[vi] = c_air
									end
								else
									-- Lining ring
									if low then
										data[vi] = c_moss
									elseif step % 11 == 0 then
										data[vi] = c_carved
									elseif step % 9 == 0 then
										data[vi] = c_brick
									elseif step % 17 == 0 then
										data[vi] = c_rune
									elseif step % 20 == 0 and math.abs(dy) < 1 then
										data[vi] = c_gold
									else
										data[vi] = c_dark
									end
								end
							end
						end
					end
				end
			end

			-- Lantern every ~12 samples, hung from ceiling of tube
			if si % 12 == 0 then
				set_if_in(data, area, minp, maxp, cx, cy + 1, cz, c_lantern)
			end
		end
	end

	-- 3) Galleries at quarter-turns
	for turn = 0, math.floor(SPIRAL_TURNS) do
		local t = (turn + 0.25) / SPIRAL_TURNS
		local gy = math.floor(SPIRAL_START_Y + t * (SPIRAL_END_Y - SPIRAL_START_Y) + 0.5)
		local c = spiral_center(gy)
		local gx, gz = math.floor(c.x + 0.5), math.floor(c.z + 0.5)

		for dz = -3, 3 do
			for dx = -3, 3 do
				for dy = 0, 3 do
					local x, y, z = gx + dx, gy + dy, gz + dz
					if x >= minp.x and x <= maxp.x
						and y >= minp.y and y <= maxp.y
						and z >= minp.z and z <= maxp.z then
						local vi = area:index(x, y, z)
						local r2 = dx * dx + dz * dz
						if r2 <= 9 then
							if dy == 0 then
								data[vi] = (r2 <= 1) and c_obs or c_gem
							elseif dy <= 2 and r2 <= 6 then
								data[vi] = c_air
							elseif dy == 3 and r2 <= 8 then
								data[vi] = c_carved
							end
						end
					end
				end
			end
		end
		for _, off in ipairs({{-2, -2}, {-2, 2}, {2, -2}, {2, 2}}) do
			for dy = 0, 2 do
				set_if_in(data, area, minp, maxp, gx + off[1], gy + dy, gz + off[2], c_pillar)
			end
		end
		set_if_in(data, area, minp, maxp, gx + 1, gy + 1, gz + 1, c_crystal_b)
		set_if_in(data, area, minp, maxp, gx - 1, gy + 1, gz + 1, c_crystal_p)
		set_if_in(data, area, minp, maxp, gx + 1, gy + 1, gz - 1, c_crystal_c)
		set_if_in(data, area, minp, maxp, gx, gy + 1, gz, c_lantern)
	end

	-- 4) Summit shrine
	local peak_y = SPIRE_TOP_Y - 3
	for dz = -2, 2 do
		for dx = -2, 2 do
			for dy = 0, 3 do
				local x, y, z = SPIRE_CX + dx, peak_y + dy, SPIRE_CZ + dz
				if x >= minp.x and x <= maxp.x
					and y >= minp.y and y <= maxp.y
					and z >= minp.z and z <= maxp.z then
					local vi = area:index(x, y, z)
					local r2 = dx * dx + dz * dz
					if dy == 0 and r2 <= 4 then
						data[vi] = c_marble
					elseif dy > 0 and dy < 3 and r2 <= 1 then
						data[vi] = c_air
					elseif dy == 3 and r2 <= 2 then
						data[vi] = c_gold
					elseif dy > 0 and r2 == 4 then
						data[vi] = c_glass
					end
				end
			end
		end
	end
	set_if_in(data, area, minp, maxp, SPIRE_CX, peak_y + 1, SPIRE_CZ, c_lantern)

	-- 5) Approach plaza + entrance (outside the mountain, room to look around)
	local entrance = spiral_center(SPIRAL_START_Y)
	local ex = math.floor(entrance.x + 0.5)
	local ez = math.floor(entrance.z + 0.5)
	-- Clear a viewing terrace east of the entrance
	for z = ez - 4, ez + 4 do
		for x = ex, ex + 14 do
			for y = GROUND_Y + 1, GROUND_Y + 6 do
				set_if_in(data, area, minp, maxp, x, y, z, c_air)
			end
			local gy = GROUND_Y
			if x >= minp.x and x <= maxp.x
				and gy >= minp.y and gy <= maxp.y
				and z >= minp.z and z <= maxp.z then
				local vi = area:index(x, gy, z)
				if math.abs(z - ez) <= 1 or x <= ex + 2 then
					data[vi] = c_path
				elseif data[vi] == c_stone or data[vi] == c_sand then
					data[vi] = c_grass
				end
			end
		end
	end
	-- Entrance arch
	for dy = 1, 3 do
		set_if_in(data, area, minp, maxp, ex, GROUND_Y + dy, ez - 2, c_carved)
		set_if_in(data, area, minp, maxp, ex, GROUND_Y + dy, ez + 2, c_carved)
	end
	set_if_in(data, area, minp, maxp, ex, GROUND_Y + 4, ez, c_gold)
	set_if_in(data, area, minp, maxp, ex, GROUND_Y + 4, ez - 1, c_carved)
	set_if_in(data, area, minp, maxp, ex, GROUND_Y + 4, ez + 1, c_carved)

	-- 6) Base flora
	for z = minp.z, maxp.z do
		for x = minp.x, maxp.x do
			local dx = x - SPIRE_CX
			local dz = z - SPIRE_CZ
			local dist_xz = math.sqrt(dx * dx + dz * dz)
			if dist_xz > SPIRE_BASE_R - 0.5 and dist_xz < SPIRE_BASE_R + 5 then
				local h = (x * 73856093 + z * 19349663) % 1000
				local y = GROUND_Y + 1
				if y >= minp.y and y <= maxp.y then
					local vi = area:index(x, y, z)
					if data[vi] == c_air then
						if h < 35 then
							data[vi] = c_flower
						elseif h < 60 then
							data[vi] = c_vine
						end
					end
				end
			end
		end
	end
end

mapgen_box.register_generator(layout, {generate = generate})
