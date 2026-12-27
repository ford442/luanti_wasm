-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- The ride's path and the park's extent, which both environments need.

-- Build a dense polyline from control points (Catmull-Rom-ish linear densify).
local function densify(points, step)
	step = step or 0.75
	local out = {}
	for i = 1, #points - 1 do
		local a = points[i]
		local b = points[i + 1]
		local d = vector.distance(a, b)
		local n = math.max(1, math.floor(d / step))
		for k = 0, n - 1 do
			local t = k / n
			out[#out + 1] = {
				x = a.x + (b.x - a.x) * t,
				y = a.y + (b.y - a.y) * t,
				z = a.z + (b.z - a.z) * t,
			}
		end
	end
	out[#out + 1] = vector.copy(points[#points])
	return out
end

-- Ornate grand loop: station → climb → left loop → helix climb → drop → figure-S → home.
local function build_grand_loop()
	local controls = {
		-- Station platform (heading +Z)
		{x = 0, y = 10.5, z = 0},
		{x = 0, y = 10.5, z = 6},
		-- First climb
		{x = 0, y = 12, z = 12},
		{x = 0, y = 15, z = 18},
		{x = 0, y = 18, z = 24},
		-- High straight with ornament zone
		{x = 0, y = 20, z = 30},
		{x = 4, y = 20, z = 36},
		-- Left bank curve
		{x = 12, y = 19, z = 40},
		{x = 20, y = 18, z = 38},
		{x = 24, y = 17, z = 30},
		-- Small loop-ish vertical oval (stylized)
		{x = 24, y = 14, z = 24},
		{x = 24, y = 12, z = 20},
		{x = 24, y = 14, z = 16},
		{x = 24, y = 18, z = 14},
		{x = 24, y = 22, z = 16},
		{x = 24, y = 24, z = 20},
		{x = 24, y = 22, z = 24},
		{x = 24, y = 18, z = 26},
		-- Helix / spiral climb
		{x = 18, y = 16, z = 28},
		{x = 12, y = 17, z = 24},
		{x = 10, y = 19, z = 16},
		{x = 14, y = 21, z = 10},
		{x = 20, y = 23, z = 8},
		{x = 26, y = 24, z = 12},
		{x = 28, y = 25, z = 18},
		-- Peak and dramatic drop
		{x = 26, y = 26, z = 24},
		{x = 20, y = 22, z = 28},
		{x = 12, y = 16, z = 28},
		{x = 4, y = 12, z = 24},
		{x = -4, y = 11, z = 16},
		-- S-curve return over the park
		{x = -10, y = 12, z = 8},
		{x = -14, y = 14, z = 0},
		{x = -12, y = 16, z = -8},
		{x = -4, y = 14, z = -12},
		{x = 4, y = 12, z = -10},
		{x = 8, y = 11, z = -4},
		-- Final approach into station
		{x = 4, y = 10.5, z = 0},
		{x = 0, y = 10.5, z = 0},
	}
	return densify(controls, 0.7)
end

local PATHS = {
	grand_loop = build_grand_loop(),
}

local GROUND_Y = 8
local WATER_Y = 6
local GEN_MIN = {x = -36, y = 0, z = -24}
local GEN_MAX = {x = 40, y = 32, z = 48}

return {
	PATHS = PATHS,
	GROUND_Y = GROUND_Y,
	WATER_Y = WATER_Y,
	GEN_MIN = GEN_MIN,
	GEN_MAX = GEN_MAX,
	-- The box the park is written into.
	min = GEN_MIN,
	max = GEN_MAX,
}
