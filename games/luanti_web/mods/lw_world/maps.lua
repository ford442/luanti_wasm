-- Luanti
-- SPDX-License-Identifier: LGPL-2.1-or-later
-- Copyright (C) 2026 The Luanti Contributors

-- Where the themed maps go: the atlas.
--
-- `lw_maps` owns what each map *is* — its schematic, footprint, spawn and the
-- atmosphere it wants. This file owns where it sits relative to the plaza and
-- how a visitor walks there:
--
--                                                concert arena
--                                                    |
--           thunder chapel                      Around arena
--         (north-northwest)                  (north-northeast)
--          smoke caldera                   crystal bazaar
--           (northwest)                     (northeast)
--                   \                         /
--                    \     [ hub plaza ]     /
--                     \   /   /  |    \     /
--         Halloween lane /  snow    giant fruit
--              (west)   / mountain     garden
--                      /  (south)     (east)
--   cabaret club   lighthouse tide         \
--  (west-southwest)  (southwest)         rainbow storm
--                                        (southeast)
--
-- and spurs off islands rather than the plaza, whose faces are full: the
-- laser serpent west of the smoke caldera, out of its basalt tube, the mirror
-- hall east of the crystal bazaar, out of the end of its arcade, the
-- waterfall cascade south of the snowy mountain, out of its tunnel's south
-- mouth, the Christmas village east of the fruit garden, off the end of its
-- path, the Weeks on Fire Christmas south of the laser serpent's field,
-- Cliff Rim Overlook east of the Christmas village, the sky arches east
-- of the rainbow storm, out of its far landing, the slot canyon south of
-- Cliff Rim Overlook, the crater rim east of it, the storm coast west of
-- the lighthouse tide, the crystal tower east of the crater rim, and the
-- alpine ridge west of the waterfall cascade.
--
-- Each map is one island with its own beach, in one sea, joined to the plaza
-- by a paved causeway with a themed gate at the hub end. Fly is on for
-- everyone, but every causeway is walkable, which is the point of the
-- acceptance test: a visitor with no privileges can still get to all of them.
--
-- Each island is a single schematic op. That is deliberate: the maps together
-- are tens of thousands of authored nodes, and expressing them as box ops
-- would put that many entries in the build list that every chunk in the atlas
-- then has to be tested against.

local maps = {}

-- Beach around each map's footprint, then open water around that.
local RIM = 2
local MOAT = 7

maps.RIM = RIM
maps.MOAT = MOAT

local function expand(box, amount)
	return {
		x0 = box.x0 - amount, z0 = box.z0 - amount,
		x1 = box.x1 + amount, z1 = box.z1 + amount,
	}
end

local function footprint(map)
	return {x0 = map.min.x, z0 = map.min.z, x1 = map.max.x, z1 = map.max.z}
end
maps.footprint = footprint

local function inside(box, x, z)
	return x >= box.x0 and x <= box.x1 and z >= box.z0 and z <= box.z1
end

-- `box` minus `hole`, as up to four boxes. Used to lay water everywhere the
-- showcase island is not: a fill wide enough to be convenient would otherwise
-- punch a channel through the island the ops before it built.
local function subtract(box, hole)
	if hole.x1 < box.x0 or hole.x0 > box.x1 or hole.z1 < box.z0 or hole.z0 > box.z1 then
		return {box}
	end
	local out = {}
	local function add(x0, z0, x1, z1)
		if x0 <= x1 and z0 <= z1 then
			out[#out + 1] = {x0 = x0, z0 = z0, x1 = x1, z1 = z1}
		end
	end
	add(box.x0, box.z0, hole.x0 - 1, box.z1)
	add(hole.x1 + 1, box.z0, box.x1, box.z1)
	local x0, x1 = math.max(box.x0, hole.x0), math.min(box.x1, hole.x1)
	add(x0, box.z0, x1, hole.z0 - 1)
	add(x0, hole.z1 + 1, x1, box.z1)
	return out
end
maps.subtract = subtract

-- The causeways, one per map, each a list of legs from the plaza outward.
--
-- A leg is a paved strip one node above the water, three or four nodes wide,
-- axis-aligned so it is one box op. Consecutive legs overlap by their width,
-- which is what makes the corner. The first leg starts on the plaza's edge
-- and crosses the showcase island's open lawn; the last one ends on the map's
-- own edge, level with its spawn. The north side of the plaza is the hub tour
-- (library, courtyard, gallery, theater), so the diagonal maps leave by
-- the plaza's sides and turn in the open water instead.
--
-- `gate` is where the themed posts and the poster stand, beside the first leg
-- inside the plaza. A causeway with `from = <map id>` is a spur that leaves
-- that map's beach instead, with its gate there. util/content/test_luanti_web_maps.lua walks every leg and
-- checks it reaches the spawn without crossing another island, another
-- causeway or a hub building.
function maps.causeways(api)
	local PLAZA = api.PLAZA
	return {
		{
			map = "halloween",
			legs = {
				{x0 = -52, z0 = -9, x1 = PLAZA.x0, z1 = -7},
			},
			gate = {x = PLAZA.x0 + 1, z = -11},
			post = "lw_maps:pumpkin",
			sign = "West: the Halloween lane. Carved lanterns, a graveyard, a " ..
				"haunted house you can walk through from cellar to attic, and " ..
				"a porch stage. It is dusk over there and only over there.",
		},
		{
			map = "fruit_garden",
			legs = {
				{x0 = PLAZA.x1, z0 = -9, x1 = 52, z1 = -7},
			},
			gate = {x = PLAZA.x1 - 1, z = -11},
			post = "lw_maps:leaves",
			sign = "East: the giant fruit garden. A watermelon you walk into, " ..
				"a sliced melon used as an amphitheatre, and a juice channel " ..
				"between them. Every fruit on it is dyed wool.",
		},
		{
			map = "snow_mountain",
			legs = {
				{x0 = 5, z0 = -34, x1 = 8, z1 = PLAZA.z0},
			},
			-- West of the deck, not east: the rainbow storm's causeway leaves
			-- the plaza's east face two rows north of here.
			gate = {x = 3, z = PLAZA.z0 + 1},
			post = "lw_maps:packed_snow",
			sign = "South: the snowy mountain. A switchback trail to the " ..
				"overlook, an ice cave, a timbered mineshaft, and a tunnel " ..
				"that comes out on the far face.",
		},
		{
			-- Out of the plaza's south side west of the snow causeway, west
			-- along the gap between the showcase island and the mountain's
			-- beach, then south onto the lighthouse's shore.
			map = "lighthouse_tide",
			legs = {
				{x0 = -8, z0 = -30, x1 = -5, z1 = PLAZA.z0},
				{x0 = -40, z0 = -30, x1 = -5, z1 = -28},
				{x0 = -40, z0 = -45, x1 = -38, z1 = -28},
			},
			-- East of the deck, not west: the cabaret's causeway leaves the
			-- plaza's west face at its south-west corner, next to it.
			gate = {x = -3, z = PLAZA.z0 + 1},
			post = "lw_nodes:lamp",
			sign = "Southwest: the lighthouse tide. Climb the spiral stair to " ..
				"the lamp, walk the jetty over its glass-bottomed tide pools, " ..
				"then take the tunnel along the lagoon bed underneath it. " ..
				"It is blue hour over there.",
		},
		{
			-- Out of the plaza's east side north of the garden causeway, north
			-- up the channel between the showcase island and the garden, then
			-- east into the bazaar's arcade. One row south of the plaza's
			-- north-east corner, which the Around arena's causeway leaves by;
			-- the gate stands back from the edge, clear of both decks.
			map = "crystal_bazaar",
			legs = {
				{x0 = PLAZA.x1, z0 = -4, x1 = 47, z1 = -2},
				{x0 = 45, z0 = -4, x1 = 47, z1 = 43},
				{x0 = 45, z0 = 41, x1 = 54, z1 = 43},
			},
			gate = {x = PLAZA.x1 - 5, z = -5},
			post = "lw_maps:lantern",
			sign = "Northeast: the crystal night bazaar. A glass-vaulted " ..
				"arcade of stalls whose lanterns chase each other round it, a " ..
				"dome you can walk up onto, and a cistern under it lit only by " ..
				"torches. It is night over there.",
		},
		{
			-- Out of the plaza's west side north of the Halloween causeway,
			-- north up the channel between the showcase island and the lane,
			-- then west onto the caldera's trailhead. It leaves one row south
			-- of the plaza's north-west corner, which the thunder chapel's
			-- causeway leaves by, and its gate stands back from the edge: the
			-- crystal bazaar's causeway and gate, mirrored.
			map = "smoke_caldera",
			legs = {
				{x0 = -47, z0 = -4, x1 = PLAZA.x0, z1 = -2},
				{x0 = -47, z0 = -4, x1 = -45, z1 = 42},
				{x0 = -57, z0 = 40, x1 = -45, z1 = 42},
			},
			gate = {x = PLAZA.x0 + 5, z = -5},
			post = "lw_maps:lava",
			sign = "Northwest: the smoke caldera. A ring trail up the cone, a " ..
				"glass lip over the glowing crater, a switchback down into it, " ..
				"and a basalt tube out the far side. It is red hour over there.",
		},
		{
			-- Out of the plaza's east face south of the garden causeway, across
			-- the lawn, south down the channel between the snow mountain and
			-- the garden, then east onto the first arch's landing.
			map = "rainbow_storm",
			legs = {
				{x0 = PLAZA.x1, z0 = -16, x1 = 36, z1 = -14},
				{x0 = 34, z0 = -110, x1 = 36, z1 = -14},
				{x0 = 34, z0 = -110, x1 = 39, z1 = -108},
			},
			gate = {x = PLAZA.x1 - 2, z = -12},
			post = "lw_nodes:wool_yellow",
			sign = "Southeast: the rainbow storm. Walk over the rainbows, arch " ..
				"to arch, under a thunderstorm; lightning strikes the rods on " ..
				"the crests. The storm is only over that island.",
		},
		{
			-- Out of the plaza's east face at its north-east corner, along the
			-- gallery's south wall, then north up the channel east of the hub
			-- tour — past the gallery and the theater — onto the arena's
			-- south face, under its marquee.
			map = "around_arena",
			legs = {
				{x0 = PLAZA.x1, z0 = 1, x1 = 42, z1 = 3},
				{x0 = 40, z0 = 1, x1 = 42, z1 = 75},
			},
			gate = {x = PLAZA.x1 - 3, z = 1},
			post = "lw_maps:stage_light",
			sign = "North-east: the Around arena. Lace Waterfall's stage at " ..
				"night: lights race round the truss and lasers sweep the " ..
				"floor. Walk through it, out of its east side, for the concert.",
		},
		{
			-- A spur, not a causeway from the plaza: the plaza's faces are
			-- full, so the concert arena is reached through the Around arena.
			-- Out of its east edge between two truss columns (local 24, 21),
			-- east over the beach, then north onto the concert arena's south
			-- face, under its marquee. `from` names the map it leaves, and the
			-- gate stands on that map's beach instead of in the plaza.
			map = "concert_arena",
			from = "around_arena",
			legs = {
				{x0 = 56, z0 = 96, x1 = 60, z1 = 98},
				{x0 = 58, z0 = 96, x1 = 60, z1 = 119},
			},
			gate = {x = 55, z = 97},
			post = "lw_maps:stage_light",
			sign = "North: the concert arena. Lace Waterfall live: the song " ..
				"starts as you walk in, the band plays on the stage, and the " ..
				"lights and lasers run over a floor twice the size of this one. " ..
				"Punch an amp cab to stop or restart it.",
		},
		{
			-- The Around arena's causeway, mirrored: out of the plaza's west
			-- face at its north-west corner, along the library's south wall,
			-- then north up the channel west of the hub tour — two rows east
			-- of the caldera's, past the library and the theater — onto the
			-- chapel's path, under its arch.
			map = "halloween_storm",
			legs = {
				{x0 = -42, z0 = 1, x1 = PLAZA.x0, z1 = 3},
				{x0 = -42, z0 = 1, x1 = -40, z1 = 76},
			},
			gate = {x = PLAZA.x0 + 3, z = 1},
			post = "lw_maps:jack_o_lantern",
			sign = "North-west: the thunder chapel. A ruined chapel with an " ..
				"organ loft, a graveyard and a mausoleum under a Halloween " ..
				"thunderstorm: lightning strikes the spire, the dead oak and " ..
				"the tomb, and the thunder follows. It is night over there.",
		},
		{
			-- Out of the plaza's west face at its south-west corner, south of
			-- the Halloween causeway, west across the lawn and the moat, south
			-- down the channel between the lane's island and the lighthouse's
			-- causeway, then west along the lighthouse's north beach onto the
			-- club's door.
			map = "cabaret",
			legs = {
				{x0 = -49, z0 = -17, x1 = PLAZA.x0, z1 = -15},
				{x0 = -49, z0 = -42, x1 = -47, z1 = -15},
				{x0 = -73, z0 = -42, x1 = -47, z1 = -40},
			},
			gate = {x = PLAZA.x0 + 4, z = -13},
			post = "lw_maps:lantern",
			sign = "West-southwest: the cabaret club. A velvet stage with " ..
				"chasing bulbs where Rubella and Lillith perform, a dance " ..
				"floor, candlelit tables and a bar. It is late night over there.",
		},
		{
			-- A spur, like the concert arena's: out of the mouth of the smoke
			-- caldera's basalt tube on its west face (local 0, 18), straight
			-- west over the water onto the laser serpent's walk. The gate
			-- stands on the caldera's beach, in front of the tube.
			map = "laser_serpent",
			from = "smoke_caldera",
			legs = {
				{x0 = -104, z0 = 39, x1 = -97, z1 = 41},
			},
			gate = {x = -96, z = 40},
			post = "lw_maps:laser_block",
			sign = "West: the laser serpent. A serpent of glowing scales " ..
				"coiled on a night ash field, with lasers sweeping the walk " ..
				"past it. Punch the console at the end of the walk to change " ..
				"the beams.",
		},
		{
			-- A spur out of the east end of the crystal bazaar's arcade (local
			-- 35, 18), straight east over the water to the mirror hall's
			-- forecourt. The gate stands on the bazaar's east beach.
			map = "mirror_hall",
			from = "crystal_bazaar",
			legs = {
				{x0 = 92, z0 = 41, x1 = 99, z1 = 43},
			},
			gate = {x = 91, z = 42},
			post = "lw_maps:crystal",
			sign = "East: the mirror hall. A vault of mirror tiles at " ..
				"twilight, a crystal skull under it, a gallery whose crystals " ..
				"chase round the hall, and lasers circling the skull.",
		},
		{
			-- A spur out of the south mouth of the snowy mountain's tunnel
			-- (local 18..21, 0), straight south over the water onto the
			-- cascade's landing at the foot of the falls. The gate stands on
			-- the mountain's south beach, in front of the tunnel.
			map = "waterfall_cascade",
			from = "snow_mountain",
			legs = {
				{x0 = -2, z0 = -85, x1 = 0, z1 = -77},
			},
			gate = {x = -1, z = -76},
			post = "lw_maps:glow_cap",
			sign = "South: the waterfall cascade. A glowing river falls down " ..
				"five terraces past giant mushrooms; petals rain from the " ..
				"clouds and a volcano erupts flowers. Ride the bikes until they " ..
				"break, and dig the geodes for gems you can fuse.",
		},
		{
			-- A spur out of the east end of the fruit garden's path (local 39,
			-- 21), straight east over the water onto the Christmas village's
			-- path, under its candy-cane arches. The gate stands on the
			-- garden's east beach.
			map = "christmas",
			from = "fruit_garden",
			legs = {
				{x0 = 95, z0 = -8, x1 = 102, z1 = -6},
			},
			gate = {x = 94, z = -7},
			post = "lw_maps:candy_cane",
			sign = "East: the Christmas village. A tall tree with a chasing " ..
				"garland and a star, a bell tower to climb, a workshop cabin, a " ..
				"gingerbread house, a market, a carousel and a toy train. It is " ..
				"snowing over there.",
		},
		{
			-- A spur off the south side of the laser serpent's field (local
			-- 18, 0), straight south over the water onto the Weeks on Fire
			-- Christmas walk. The gate stands on the serpent's south beach.
			map = "wof_christmas",
			from = "laser_serpent",
			legs = {
				{x0 = -124, z0 = 13, x1 = -122, z1 = 20},
			},
			gate = {x = -123, z = 21},
			post = "lw_maps:ember_block",
			sign = "South: a Weeks on Fire Christmas. A tree on fire and " ..
				"festive anyway, lasers spiralling up it, a neon chapel, a " ..
				"crystal chorus line and a cabaret stage set for a holiday " ..
				"revue. Punch the console on the stage to change the beams.",
		},
		{
			-- East from the Christmas village, beyond its snowfield.
			map = "cliff_rim",
			from = "christmas",
			legs = {
				{x0 = 145, z0 = -8, x1 = 152, z1 = -6},
			},
			gate = {x = 144, z = -7},
			post = "lw_maps:basalt",
			sign = "East: Cliff Rim Overlook. Climb the cliff's switchbacks " ..
				"through rock and out onto glass above a glowing chasm.",
		},
		{
			-- A spur off the rainbow storm's east landing (local 63, 11): on
			-- along the rainbow's own middle row, east over the water, onto
			-- the sky arches' landing. The gate stands on the storm's east
			-- beach.
			map = "sky_arches",
			from = "rainbow_storm",
			legs = {
				{x0 = 106, z0 = -110, x1 = 113, z1 = -108},
			},
			gate = {x = 105, z = -109},
			post = "lw_maps:crystal",
			sign = "East: the sky arches. Four small platforms in a twilight " ..
				"sky, joined by thin arches: cross them as lights run up " ..
				"ahead of you, stand on a glass floor over the sea, and " ..
				"climb to the crown.",
		},
		{
			-- A spur off Cliff Rim Overlook's south beach: straight south over
			-- the water into the mouth of the slot canyon's narrows (local
			-- 8, 27). The gate stands on the overlook's south beach.
			map = "slot_canyon",
			from = "cliff_rim",
			legs = {
				{x0 = 162, z0 = -21, x1 = 164, z1 = -14},
			},
			gate = {x = 163, z = -13},
			post = "lw_maps:crystal",
			sign = "South: the slot canyon. Walk the dark narrows under " ..
				"shafts of light, climb the gorge wall to the rim and " ..
				"cross the glass bridge to the lookout.",
		},
		{
			-- A spur off Cliff Rim Overlook's east beach: straight east over
			-- the water to the crater rim's west face, at its trailhead
			-- (local 0, 17). The gate stands on the overlook's east beach.
			map = "crater_rim",
			from = "cliff_rim",
			legs = {
				{x0 = 187, z0 = 3, x1 = 193, z1 = 5},
			},
			gate = {x = 186, z = 4},
			post = "lw_maps:lava",
			sign = "East: the crater rim. Walk the whole rim of a lava " ..
				"crater, stop at four viewing platforms at four heights, " ..
				"and cross the glass bridge over the lake. It is red hour " ..
				"over there, with embers.",
		},
		{
			-- A spur off the lighthouse tide's west beach: straight west over
			-- the water to the storm coast's east meadow, where its paved walk
			-- comes in (local 35, 29). The gate stands on the lighthouse beach.
			map = "storm_coast",
			from = "lighthouse_tide",
			legs = {
				{x0 = -72, z0 = -67, x1 = -69, z1 = -65},
			},
			gate = {x = -68, z = -66},
			post = "lw_nodes:gold_trim",
			sign = "West: the storm coast. Walk the cliff path up and down " ..
				"to three overlooks on a stormy sea, past a shipwreck and a " ..
				"broken jetty, out onto a half-glass platform. Lightning " ..
				"strikes the rods offshore.",
		},
		{
			-- A spur off the crater rim's east beach: straight east over the
			-- water to the crystal tower's paved walk (local 0, 13), which
			-- runs on to its door. The gate stands on the crater rim's beach.
			map = "crystal_tower",
			from = "crater_rim",
			legs = {
				{x0 = 232, z0 = 3, x1 = 235, z1 = 5},
			},
			gate = {x = 231, z = 4},
			post = "lw_maps:crystal",
			sign = "East: the crystal tower. Climb the spiral stair inside a " ..
				"tall glass-ribbed tower, stop at every window for a framed " ..
				"view of floating rocks, glowing flora and slender arches, " ..
				"and come out on the open crown.",
		},
		{
			-- A spur off the waterfall cascade's west lawn (local 0, 45):
			-- straight west over the water to the alpine ridge's landing (local
			-- 36, 5), where the climb to the first platform begins. The gate
			-- stands on the cascade's west beach.
			map = "alpine_ridge",
			from = "waterfall_cascade",
			legs = {
				{x0 = -29, z0 = -92, x1 = -23, z1 = -90},
			},
			gate = {x = -21, z = -91},
			post = "lw_maps:packed_ice",
			sign = "West: the alpine ridge. Climb to a viewing platform, " ..
				"shelter in the alcove halfway, cross the ice bridge with " ..
				"nothing but sea on either side, and look back at the pale " ..
				"peaks from the far summit.",
		},
	}
end

-- Is the leg's long axis x? Decides which way its rails and gate run.
local function along_x(box)
	return box.x1 - box.x0 > box.z1 - box.z0
end
maps.along_x = along_x

-- `api` is lw_world's build vocabulary: see init.lua. Returns the bounding box
-- the atlas adds, so init.lua can widen the box it generates into.
function maps.build(api)
	local fill, put, schem, label = api.fill, api.put, api.schem, api.label
	local GROUND, FLOOR, WATER = api.GROUND, api.FLOOR, api.WATER
	local HUB, PLAZA = api.HUB, api.PLAZA
	local BUILDINGS = api.BUILDINGS or {}

	local causeways = maps.causeways(api)

	-- The atlas is one sea: everything from the showcase island's own moat out
	-- to the far side of the farthest island's moat. Measured first, because
	-- the islands are then built on top of it.
	local sea = nil
	local function cover(box)
		if not sea then
			sea = {x0 = box.x0, z0 = box.z0, x1 = box.x1, z1 = box.z1}
			return
		end
		sea.x0 = math.min(sea.x0, box.x0)
		sea.z0 = math.min(sea.z0, box.z0)
		sea.x1 = math.max(sea.x1, box.x1)
		sea.z1 = math.max(sea.z1, box.z1)
	end
	local top = FLOOR + 4
	for _, map in ipairs(lw_maps.maps) do
		cover(expand(footprint(map), RIM + MOAT))
		top = math.max(top, map.max.y)
	end
	for _, way in ipairs(causeways) do
		for _, leg in ipairs(way.legs) do
			cover(expand(leg, 2))
		end
	end

	-- 1. Water first, everywhere but the showcase island's own box (which
	-- build_island() has already flooded and built on), so the land below
	-- overwrites it and the sea has no holes between the islands.
	for _, box in ipairs(subtract(sea, HUB)) do
		fill(box.x0, 0, box.z0, box.x1, WATER, box.z1, "lw_nodes:water")
	end

	-- 2. Each island's shelf and beach, and solid rock under the schematic.
	for _, map in ipairs(lw_maps.maps) do
		local box = expand(footprint(map), RIM)
		fill(box.x0, 0, box.z0, box.x1, GROUND - 1, box.z1, "lw_nodes:stone")
		fill(box.x0, GROUND, box.z0, box.x1, GROUND, box.z1, "lw_nodes:sand")
		-- The schematic carries its own three ground layers from map.min.y up,
		-- so everything below that is plain rock.
		fill(map.min.x, 0, map.min.z, map.max.x, map.min.y - 1, map.max.z,
			"lw_nodes:stone")
	end

	-- 3. Causeway decks, their rails, and the gate they leave the hub by.
	for _, way in ipairs(causeways) do
		for _, deck in ipairs(way.legs) do
			fill(deck.x0, GROUND, deck.z0, deck.x1, GROUND, deck.z1, "lw_nodes:paving")
			-- Clear the moat rail where the deck crosses the showcase island's
			-- edge: build_paths() fences that line, and a fence in the middle
			-- of a causeway is exactly the sort of thing nobody notices until
			-- a visitor walks into it.
			fill(deck.x0, FLOOR, deck.z0, deck.x1, FLOOR + 3, deck.z1, "air")
		end
		-- Rails go on after every leg is cleared, and only where they would
		-- not stand on another leg: that is what leaves the corners open.
		local function on_deck(x, z)
			for _, leg in ipairs(way.legs) do
				if x >= leg.x0 and x <= leg.x1 and z >= leg.z0 and z <= leg.z1 then
					return true
				end
			end
			return false
		end
		-- Nor on the plaza, which has its own lip, nor in a hub building's
		-- wall: the arena's causeway runs along the gallery's south face.
		local function rail(x, z)
			if on_deck(x, z) or inside(PLAZA, x, z) then
				return
			end
			for _, building in ipairs(BUILDINGS) do
				if inside(building, x, z) then
					return
				end
			end
			put(x, FLOOR, z, "lw_nodes:fence")
		end
		for _, deck in ipairs(way.legs) do
			if along_x(deck) then
				for x = deck.x0, deck.x1, 2 do
					rail(x, deck.z0 - 1)
					rail(x, deck.z1 + 1)
				end
			else
				for z = deck.z0, deck.z1, 2 do
					rail(deck.x0 - 1, z)
					rail(deck.x1 + 1, z)
				end
			end
		end

		-- The gate: two posts topped with something from the map they point
		-- at, so the exits read apart at a glance from the fountain.
		local map = lw_maps.by_id[way.map]
		local gx, gz = way.gate.x, way.gate.z
		local across = along_x(way.legs[1])
		for _, offset in ipairs({-2, 2}) do
			local px = across and gx or gx + offset
			local pz = across and gz + offset or gz
			fill(px, FLOOR, pz, px, FLOOR + 2, pz, "lw_nodes:column")
			put(px, FLOOR + 3, pz, way.post)
		end
		put(gx, FLOOR, gz, "lw_nodes:pedestal")
		put(gx, FLOOR + 1, gz, "lw_nodes:poster")
		label(gx, FLOOR + 1, gz, map.title .. "\n" .. way.sign ..
			"\n/maps " .. map.id .. " goes straight there.")
	end

	-- 4. The maps themselves, last, so each one owns its whole footprint.
	for _, map in ipairs(lw_maps.maps) do
		local piece = schem(map.min.x, map.min.y, map.min.z, map.schem)
		assert(piece.size.x == map.size.x and piece.size.y == map.size.y
			and piece.size.z == map.size.z,
			("lw_world: %s.mts is %dx%dx%d but lw_maps says %dx%dx%d; " ..
				"rerun util/content/generate_luanti_web_maps.py")
				:format(map.schem, piece.size.x, piece.size.y, piece.size.z,
					map.size.x, map.size.y, map.size.z))
	end

	-- 5. Dance stages. Marks and a director node per themed map, stamped after
	-- the schematic so they sit on the build rather than inside it, plus the
	-- stage registration that tells lw_dance which routine belongs where.
	-- Local coordinates are the map schematic's own, checked against what
	-- util/content/generate_luanti_web_maps.py puts there.
	--
	-- The snow mountain has no stage: the routines are all people and there is
	-- no penguin rig in the tree. A line of recoloured humans on an overlook
	-- would be a worse demo than an empty overlook, so it waits for a mesh.
	local STAGES = {
		{
			routine = "porch_haunt",
			map = "halloween",
			-- The porch deck, with the audience east of it on the two rows of
			-- seats. The lead stands a node forward of the other two.
			pos = {5, 6, 8},
			node = {3, 6, 9},
			facing = {x = 1, y = 0, z = 0},
			marks = {
				{5, 6, 8, "mark_lead"},
				{4, 6, 6, "mark_1"},
				{4, 6, 10, "mark_2"},
			},
			sign = "Porch director: punch to raise the haunt, punch again to " ..
				"send it back. /routine join dances along with it.",
		},
		{
			routine = "fruit_stomp",
			map = "fruit_garden",
			-- The floor of the melon bowl, with the audience on the path to
			-- the north. Only the mascot gets a mark: the berry is on a raft.
			pos = {28, 2, 11},
			node = {26, 4, 20},
			facing = {x = 0, y = 0, z = 1},
			marks = {{28, 2, 11, "mark_lead"}},
			sign = "Garden director: punch to start the fruit stomp. The melon " ..
				"has no skeleton and dances anyway; the berry rides the juice.",
		},
		{
			-- The crown of the glass dome, with the audience on the rim and the
			-- stair up from the north souk. The theater's own chorus line: a
			-- second stage for an existing routine, not a new one.
			id = "bazaar_dome",
			routine = "chorus_line_v1",
			map = "crystal_bazaar",
			pos = {18, 12, 18},
			node = {23, 9, 23},
			facing = {x = 0, y = 0, z = 1},
			marks = {
				{18, 12, 18, "mark_lead"},
				{16, 12, 18, "mark_1"},
				{20, 12, 18, "mark_2"},
			},
			sign = "Dome director: punch for the theater's chorus line, up on " ..
				"the glass. It is the theater's own routine, so one of the two " ..
				"stages dances it at a time. /routine join dances along.",
		},
		{
			-- The cabaret's revue: Rubella and Lillith on the deck between the
			-- cabs, the fans on the dance floor below. The director is on the
			-- floor south of the stage stair, so it puts the band on stage
			-- even before any cabaret song has been added; with songs, the
			-- cabs start the same routine on the song's clock.
			routine = "cabaret_revue",
			map = "cabaret",
			pos = {7, 5, 13},
			node = {11, 4, 4},
			facing = {x = 1, y = 0, z = 0},
			marks = {},
			sign = "Cabaret director: punch to bring Rubella and Lillith on " ..
				"stage, and again to send them off. With cabaret songs " ..
				"installed it plays the first one from the stage cabs.",
		},
	}

	for _, stage in ipairs(STAGES) do
		local map = lw_maps.by_id[stage.map]
		local function world(local_pos)
			return {
				x = map.min.x + local_pos[1],
				y = map.min.y + local_pos[2],
				z = map.min.z + local_pos[3],
			}
		end
		for _, mark in ipairs(stage.marks) do
			local at = world(mark)
			put(at.x, at.y, at.z, "lw_dance:" .. mark[4])
		end
		local node = world(stage.node)
		put(node.x, node.y, node.z, "lw_dance:director")
		label(node.x, node.y, node.z, stage.sign)
		lw_dance.register_stage({
			id = stage.id,
			routine = stage.routine,
			pos = world(stage.pos),
			node = node,
			facing = stage.facing,
		})
	end

	return {
		min = {x = sea.x0, y = 0, z = sea.z0},
		max = {x = sea.x1, y = top + 2, z = sea.z1},
	}
end

return maps
