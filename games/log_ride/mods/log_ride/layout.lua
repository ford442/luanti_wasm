-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- The flume's path and the park's extent, which both environments need.

local function densify(points, step)
	step = step or 0.65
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

-- Boarding dock → slow channel → climb chain-lift style (slow rise) →
-- big drop → winding canyon → splash pool → lazy river home.
local function build_jungle_flume()
	local controls = {
		-- Boarding
		{x = 0, y = 9.2, z = 0},
		{x = 0, y = 9.2, z = 5},
		{x = 0, y = 9.3, z = 10},
		-- Gentle meander
		{x = 3, y = 9.5, z = 14},
		{x = 7, y = 10, z = 16},
		{x = 10, y = 10.5, z = 14},
		-- Lift hill (slow rise)
		{x = 12, y = 12, z = 10},
		{x = 12, y = 14, z = 6},
		{x = 12, y = 16, z = 2},
		{x = 12, y = 18, z = -2},
		{x = 10, y = 19, z = -6},
		-- Crest
		{x = 6, y = 19.5, z = -8},
		{x = 2, y = 19, z = -8},
		-- Big drop
		{x = -2, y = 16, z = -7},
		{x = -6, y = 13, z = -5},
		{x = -8, y = 11, z = -1},
		{x = -8, y = 10, z = 4},
		-- Banked curve into canyon
		{x = -6, y = 9.5, z = 9},
		{x = -2, y = 9.2, z = 13},
		{x = 4, y = 9.0, z = 16},
		{x = 10, y = 8.8, z = 18},
		{x = 16, y = 8.6, z = 16},
		{x = 18, y = 8.5, z = 10},
		-- Twist through trees
		{x = 16, y = 8.5, z = 4},
		{x = 12, y = 8.4, z = 0},
		{x = 8, y = 8.3, z = -4},
		{x = 4, y = 8.2, z = -8},
		{x = -2, y = 8.2, z = -10},
		{x = -8, y = 8.3, z = -8},
		{x = -12, y = 8.5, z = -2},
		-- Splash pool approach
		{x = -14, y = 8.2, z = 4},
		{x = -12, y = 7.5, z = 10},
		{x = -8, y = 7.2, z = 14},
		{x = -2, y = 7.2, z = 16},
		-- Lazy river back toward dock
		{x = 4, y = 7.5, z = 14},
		{x = 8, y = 8.0, z = 10},
		{x = 6, y = 8.5, z = 5},
		{x = 2, y = 9.0, z = 2},
		{x = 0, y = 9.2, z = 0},
	}
	return densify(controls, 0.6)
end

local PATHS = {
	jungle_flume = build_jungle_flume(),
}

local GROUND_Y = 7
local WATER_Y = 6
local GEN_MIN = {x = -28, y = 0, z = -18}
local GEN_MAX = {x = 28, y = 26, z = 28}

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
