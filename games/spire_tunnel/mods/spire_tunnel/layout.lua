-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- The geometry of the spire and its spiral, which both environments need.

local GROUND_Y = 4
local WATER_Y = 3
local SPIRE_CX = 0
local SPIRE_CZ = 0
local SPIRE_BASE_R = 18
local SPIRE_TOP_Y = 42
local SPIRE_BASE_Y = GROUND_Y
local TUNNEL_R = 2 -- hollow radius of walkway tube
local LINING_R = 3 -- outer lining radius
local SPIRAL_CORE_R = 8 -- radius of spiral centerline from axis
local SPIRAL_TURNS = 3.5
local SPIRAL_START_Y = GROUND_Y + 2
local SPIRAL_END_Y = SPIRE_TOP_Y - 5

local GEN_PAD = 10
local GEN_MIN = {
	x = -SPIRE_BASE_R - GEN_PAD,
	y = 0,
	z = -SPIRE_BASE_R - GEN_PAD,
}
local GEN_MAX = {
	x = SPIRE_BASE_R + GEN_PAD,
	y = SPIRE_TOP_Y + 4,
	z = SPIRE_BASE_R + GEN_PAD,
}

-- Spire radius at height y (tapers to a point)
local function spire_radius_at(y)
	if y < SPIRE_BASE_Y then
		return SPIRE_BASE_R
	end
	if y > SPIRE_TOP_Y then
		return 0
	end
	local t = (y - SPIRE_BASE_Y) / (SPIRE_TOP_Y - SPIRE_BASE_Y)
	local taper = (1 - t) ^ 0.85
	return SPIRE_BASE_R * taper
end

local function spiral_angle_at(y)
	local t = (y - SPIRAL_START_Y) / math.max(1, SPIRAL_END_Y - SPIRAL_START_Y)
	t = math.max(0, math.min(1, t))
	return t * SPIRAL_TURNS * 2 * math.pi
end

local function spiral_center(y)
	local ang = spiral_angle_at(y)
	local t = (y - SPIRAL_START_Y) / math.max(1, SPIRAL_END_Y - SPIRAL_START_Y)
	t = math.max(0, math.min(1, t))
	local r = SPIRAL_CORE_R * (1 - 0.2 * t)
	return {
		x = SPIRE_CX + math.cos(ang) * r,
		y = y,
		z = SPIRE_CZ + math.sin(ang) * r,
	}
end

return {
	GROUND_Y = GROUND_Y,
	WATER_Y = WATER_Y,
	SPIRE_CX = SPIRE_CX,
	SPIRE_CZ = SPIRE_CZ,
	SPIRE_BASE_R = SPIRE_BASE_R,
	SPIRE_TOP_Y = SPIRE_TOP_Y,
	SPIRE_BASE_Y = SPIRE_BASE_Y,
	TUNNEL_R = TUNNEL_R,
	LINING_R = LINING_R,
	SPIRAL_CORE_R = SPIRAL_CORE_R,
	SPIRAL_TURNS = SPIRAL_TURNS,
	SPIRAL_START_Y = SPIRAL_START_Y,
	SPIRAL_END_Y = SPIRAL_END_Y,
	spire_radius_at = spire_radius_at,
	spiral_angle_at = spiral_angle_at,
	spiral_center = spiral_center,
	-- The box the mountain is written into.
	min = GEN_MIN,
	max = GEN_MAX,
}
