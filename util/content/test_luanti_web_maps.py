#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Checks for the authored themed maps (no engine required).

The interesting property of a hand-authored map is not that it exists, it is
that a visitor can *walk* it: the acceptance criteria on the map-pack issue
are a short loop on each map, a cave you enter on the snow map, a tunnel that
comes out somewhere else, and a watermelon you can stand inside. So the test
below flood-fills each schematic from its spawn under a player's movement
rules and asserts that every landmark is standable and connected.

    python3 util/content/test_luanti_web_maps.py
"""

from __future__ import annotations

import collections
import math
import pathlib
import re
import subprocess
import sys

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
ROOT = SCRIPT_DIR.parents[1]
if str(SCRIPT_DIR) not in sys.path:
	sys.path.insert(0, str(SCRIPT_DIR))

from mts_to_text import node_index, read_mts, write_mts
import generate_luanti_web_maps as maps

GAME = ROOT / "games/luanti_web"
SCHEM_DIR = GAME / "mods/lw_world/schems"
LW_MAPS = GAME / "mods/lw_maps"

# How far a player falls in one step before the route counts as a drop rather
# than a path. Luanti has no fall damage in this game, but a 12-node plunge is
# not a route anyone would call "the way round".
MAX_FALL = 6


def assert_true(cond: bool, message: str) -> None:
	if not cond:
		raise SystemExit(message)


# --------------------------------------------------------------------------
# A player, reduced to the two rules that decide whether a map is walkable
# --------------------------------------------------------------------------

class World:
	def __init__(self, schem) -> None:
		self.sx, self.sy, self.sz = schem.size
		self.names = schem.names
		self.content = schem.content

	def at(self, x: int, y: int, z: int) -> str:
		if not (0 <= x < self.sx and 0 <= y < self.sy and 0 <= z < self.sz):
			return "air"
		return self.names[self.content[node_index(self.sx, self.sy, x, y, z)]]

	def solid(self, x: int, y: int, z: int) -> bool:
		if y < 0:
			return True
		return self.at(x, y, z) not in maps.NON_WALKABLE

	def standable(self, x: int, y: int, z: int) -> bool:
		"""Feet at y, standing on the node below, head and chest clear."""
		return (0 <= x < self.sx and 0 <= z < self.sz and 0 < y < self.sy
			and self.solid(x, y - 1, z)
			and not self.solid(x, y, z) and not self.solid(x, y + 1, z))

	def reachable(self, start) -> set:
		"""Every cell a walker can get to from `start`: step up one, fall some.

		See `walk_distances`, which is this with the number of steps it takes.
		"""
		return set(self.walk_distances(start))

	def walk_distances(self, start) -> dict:
		"""Every cell a walker can get to from `start` and how many steps it takes.

		A step is one move to a neighbouring column: up one, level, or down.

		A step up needs room to jump — the walker's own column clear one above
		their head — unless it is onto a stair or slab, which is half a node
		and walked up. Anything else is a walk across at the walker's own height,
		so the neighbouring column has to be clear there — body and head — and
		only then can they drop down it. Without that, a wall with a cave on
		the far side would count as a way into the cave.
		"""
		assert_true(self.standable(*start),
			f"spawn {start} is not somewhere a player can stand "
			f"(node {self.at(*start)!r}, floor {self.at(start[0], start[1] - 1, start[2])!r})")
		seen = {start: 0}
		queue = collections.deque([start])
		while queue:
			x, y, z = queue.popleft()
			for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
				nx, nz = x + dx, z + dz
				landing = None
				if self.standable(nx, y + 1, nz) and (not self.solid(x, y + 2, z)
						or self.at(nx, y, nz) in maps.HALF_HEIGHT):
					landing = (nx, y + 1, nz)
				elif not self.solid(nx, y, nz) and not self.solid(nx, y + 1, nz):
					for ny in range(y, y - MAX_FALL - 1, -1):
						if self.standable(nx, ny, nz):
							landing = (nx, ny, nz)
							break
						if self.solid(nx, ny - 1, nz):
							break
				if landing is not None and landing not in seen:
					seen[landing] = seen[(x, y, z)] + 1
					queue.append(landing)
		return seen


# --------------------------------------------------------------------------
# What each map has to deliver, in its own local coordinates
# --------------------------------------------------------------------------

def halloween_landmarks() -> dict:
	return {
		"lane at the causeway": maps.HALLOWEEN_SPAWN,
		"pumpkin patch": (24, maps.FLOOR, 5),
		"graveyard": (9, maps.FLOOR, 26),
		"house hallway": (24, maps.HOUSE_FLOOR + 1, 27),
		"house attic": (25, maps.HOUSE_CEILING + 1, 27),
		"house cellar": (28, maps.CELLAR_FLOOR + 1, 24),
		"stage deck": (4, maps.FLOOR + 2, 6),
		"stage seating": (9, maps.FLOOR + 1, 8),
	}


def snow_landmarks(schem) -> dict:
	z0, z1 = maps.SHORTCUT_Z
	return {
		"trailhead": maps.SNOW_SPAWN,
		"summit overlook": (int(maps.PEAK[0]) + 2, maps.PEAK_TOP + 1, int(maps.PEAK[1])),
		"ice cave": (9, maps.ICE_CAVE["y"], 19),
		"west cave mouth": (1, maps.ICE_CAVE["y"], maps.ICE_CAVE["z0"] + 4),
		"mineshaft landing": (maps.SHORTCUT_X[1] + 2, maps.SHORTCUT_Y, maps.SHAFT_Z0),
		"mineshaft head": (maps.SHORTCUT_X[1] + 3, maps.SHAFT_TOP,
			maps.SHAFT_Z0 + 1 + maps.SHAFT_TOP - maps.SHORTCUT_Y),
		"tunnel south mouth": (19, maps.SHORTCUT_Y, z0),
		"tunnel north mouth": (19, maps.SHORTCUT_Y, z1),
		# Where the waterfall cascade's spur leaves, past the south mouth.
		"south edge, onto the cascade spur": (19, maps.SHORTCUT_Y, 0),
	}


def fruit_landmarks() -> dict:
	cx, _, cz = maps.MELON
	bx, _, bz = maps.BOWL
	return {
		"path at the causeway": maps.FRUIT_SPAWN,
		"inside the watermelon": (cx, maps.FLOOR + 1, cz),
		"melon amphitheatre": (bx, maps.bowl_surface(0) + 1, bz),
		"under the grape canopy": (21, maps.FLOOR, 30),
		"juice channel": (16, maps.SURFACE, 8),
	}


def lighthouse_landmarks() -> dict:
	cx, cz = maps.TOWER
	t = maps.TIDE_TUNNEL
	mid_z = (t["z0"] + t["z1"]) // 2
	head = maps.JETTY_HEAD
	pool = maps.TIDE_POOLS[1]
	return {
		"shore at the causeway": maps.LIGHTHOUSE_SPAWN,
		"lighthouse door": (cx, maps.FLOOR, cz + 5),
		"foot of the stair": (cx, maps.FLOOR, cz + 3),
		"lantern room": (cx, maps.LANTERN_FLOOR + 1, cz - 2),
		"gallery": (cx, maps.LANTERN_FLOOR + 1, cz - 6),
		"jetty head": ((head["x0"] + head["x1"]) // 2, maps.JETTY_DECK + 1, head["z0"] + 1),
		"tide pool": (pool[0] + 1, maps.JETTY_DECK, pool[2] + 1),
		"tunnel, west mouth": (maps.TUNNEL_WEST_STAIR + 2, t["floor"] + 1, mid_z),
		"tunnel, under the jetty": ((maps.JETTY["x0"] + maps.JETTY["x1"]) // 2,
			t["floor"] + 1, mid_z),
		"tunnel, east mouth": (maps.TUNNEL_EAST_STAIR, t["floor"] + 1, mid_z),
		"east ledge": (maps.TUNNEL_EAST_STAIR + 3, maps.FLOOR, mid_z),
	}


def bazaar_landmarks() -> dict:
	cx, cz = maps.ROTUNDA
	c = maps.CISTERN
	aisle = (maps.AISLE_Z[0] + maps.AISLE_Z[1]) // 2
	return {
		"arcade at the causeway": maps.BAZAAR_SPAWN,
		"stall floor, west wing": (5, maps.FLOOR, maps.AISLE_Z[0]),
		"rotunda under the dome": (cx, maps.FLOOR, cz + 2),
		"far end of the arcade": (maps.BAZAAR_SIZE[0] - 1, maps.FLOOR, aisle),
		"north souk": (10, maps.FLOOR, 30),
		"south souk": (25, maps.FLOOR, 5),
		"rim terrace": (cx, maps.RIM + 1, cz + 7),
		"dome roof": (cx, maps.dome_height(0) + 1, cz),
		"cistern": (c["x0"] + 1, 1, c["z0"] + 1),
	}


def caldera_landmarks() -> dict:
	vx, vz = int(maps.VENT[0]), int(maps.VENT[1])
	z_mid = (maps.TUBE_Z[0] + maps.TUBE_Z[1]) // 2
	inner = int(maps.VENT[0] - maps.CRATER_RADIUS) + 1
	rim = int(maps.VENT[1] + (maps.RIM_INNER + maps.RIM_OUTER) / 2)
	return {
		"trailhead": maps.CALDERA_SPAWN,
		"rim, south": (vx, maps.RIM_TOP + 1, int(maps.VENT[1] - (maps.RIM_INNER + maps.RIM_OUTER) / 2)),
		"rim, north": (vx, maps.RIM_TOP + 1, rim),
		# Just behind the parapet at the lip's tip.
		"observation lip": (vx, maps.RIM_TOP + 1, int(maps.VENT[1] + maps.LIP_REACH + 1.5)),
		"crater floor": (vx, maps.CRATER_FLOOR + 1, int(maps.VENT[1] + maps.CRATER_RADIUS - 1)),
		"lava lake": (vx + 1, maps.CRATER_FLOOR + 1, vz),
		"tube, crater mouth": (inner, maps.CRATER_FLOOR + 1, z_mid),
		"tube, far face": (maps.TUBE_MOUTH_X, maps.FLOOR, z_mid),
	}


def rainbow_landmarks() -> dict:
	mid = (maps.DECK_Z0 + maps.DECK_Z1) // 2
	sx = maps.RAINBOW_SIZE[0]
	marks = {
		"west landing": maps.RAINBOW_SPAWN,
		"east landing": (sx - 1, maps.FLOOR, mid),
	}
	for index, (x, z) in enumerate(maps.RAINBOW_RODS):
		crest = maps.arch_height(x)
		marks[f"crest of arch {index + 1}"] = (x, crest, mid)
		# The deck cell beside the rod: where a visitor stands to watch it hit.
		beside = maps.DECK_Z0 if z < maps.DECK_Z0 else maps.DECK_Z1
		marks[f"base of rod {index + 1}"] = (x, crest, beside)
	return marks


def arena_landmarks() -> dict:
	s = maps.ARENA_STAGE
	mid_x = (s["x0"] + s["x1"]) // 2
	return {
		"causeway, under the marquee": maps.ARENA_SPAWN,
		"dance floor": (mid_x, maps.FLOOR, 9),
		"front of the stage": (mid_x, maps.FLOOR, s["z0"] - 1),
		"stage deck, where the band plays": (mid_x, maps.FLOOR + 1, s["z0"] + 1),
		"back of the stage, by the banners": (mid_x, maps.FLOOR + 1, s["z1"]),
		"stage, audience-left wing": (s["x0"], maps.FLOOR + 1, s["z1"] - 3),
		"stage, audience-right wing": (s["x1"], maps.FLOOR + 1, s["z1"] - 3),
		"under the west truss": (1, maps.FLOOR, 12),
		"under the east truss": (maps.TRUSS_EDGE - 1, maps.FLOOR, 12),
		"east exit, onto the concert causeway": maps.ARENA_EAST_EXIT,
	}


def concert_landmarks() -> dict:
	s = maps.CONCERT_STAGE
	mid_x = (s["x0"] + s["x1"]) // 2
	e = maps.CONCERT_EDGE
	z0 = maps.CONCERT_RISER_Z[0]
	return {
		"causeway, under the marquee": maps.CONCERT_SPAWN,
		"dance floor": (mid_x, maps.FLOOR, 18),
		"front-of-house desk": (maps.CONCERT_DESK["x0"] + 1, maps.FLOOR + 1,
			maps.CONCERT_DESK["z"]),
		"front of the stage": (mid_x, maps.FLOOR, s["z0"] - 1),
		"stage deck, where the band plays": (mid_x, maps.FLOOR + 1, s["z0"] + 1),
		"back of the stage, by the banners": (mid_x, maps.FLOOR + 1, s["z1"]),
		"stage, audience-left wing": (s["x0"], maps.FLOOR + 1, s["z1"] - 3),
		"stage, audience-right wing": (s["x1"], maps.FLOOR + 1, s["z1"] - 3),
		"west riser, top tier": (1, maps.FLOOR + 2, z0 + 4),
		"east riser, top tier": (e - 1, maps.FLOOR + 2, z0 + 4),
	}


def storm_chapel_landmarks() -> dict:
	c = maps.CHAPEL
	m = maps.MAUSOLEUM
	return {
		"path at the causeway": maps.STORM_CHAPEL_SPAWN,
		"graveyard": (6, maps.FLOOR, 15),
		"pumpkin patch": (25, maps.FLOOR, 5),
		"chapel nave": (19, maps.FLOOR, c["z0"] + 4),
		"under the loft, at the altar": (19, maps.FLOOR, c["z1"] - 3),
		"organ loft": (19, maps.CHAPEL_LOFT + 1, c["z1"] - 4),
		"inside the mausoleum": (m["x0"] + 2, maps.FLOOR, (m["z0"] + m["z1"]) // 2),
	}


def cabaret_landmarks() -> dict:
	s = maps.CABARET_STAGE
	f = maps.CABARET_FLOOR
	b = maps.CABARET_BAR
	return {
		"door, under the awning": maps.CABARET_SPAWN,
		"dance floor": ((f["x0"] + f["x1"]) // 2, maps.FLOOR, (f["z0"] + f["z1"]) // 2),
		"stage deck, between the cabs": (s["x1"] - 1, maps.FLOOR + 1, 13),
		"stage, south wing": (s["x0"] + 1, maps.FLOOR + 1, s["z0"] + 1),
		"stage, north wing": (s["x0"] + 1, maps.FLOOR + 1, s["z1"] - 1),
		"at the bar": (b["x0"] + 2, maps.FLOOR, b["z"] - 2),
		"the Stage Director": maps.CABARET_DIRECTOR,
	}


def serpent_landmarks() -> dict:
	z = (maps.SERPENT_WALK_Z[0] + maps.SERPENT_WALK_Z[1]) // 2
	pit = maps.EMBER_PITS[0]
	h = maps.SERPENT_HEAD
	return {
		"walk at the causeway": maps.SERPENT_SPAWN,
		"west end of the walk": (maps.SERPENT_WALK_X0 + 1, maps.FLOOR, z),
		"at the serpent console": maps.SERPENT_CONSOLE_STAND,
		"by the serpent's tail": (maps.COIL_CENTRE[0], maps.FLOOR,
			int(maps.COIL_CENTRE[1] - maps.COIL_RADIUS) - 1),
		"under the serpent's head": ((h["x0"] + h["x1"]) // 2, maps.FLOOR,
			(h["z0"] + h["z1"]) // 2),
		"in the ember pit": (pit[0], maps.FLOOR, pit[1]),
		"by the HOA memo": (maps.SERPENT_MEMO[0] - 1, maps.FLOOR, maps.SERPENT_MEMO[2]),
	}


def mirror_landmarks() -> dict:
	h = maps.HALL
	sx, sz = maps.SKULL
	deck = maps.BALCONY_Y + 1
	return {
		"forecourt at the causeway": maps.MIRROR_SPAWN,
		"by the reflecting pools": (3, maps.FLOOR, maps.MIRROR_PATH_Z[0] - 1),
		"in the portal": (h["x0"], maps.FLOOR, maps.HALL_AXIS_Z),
		"before the crystal skull": (sx - maps.SKULL_PLINTH - 2, maps.FLOOR, sz),
		"behind the skull": (sx + maps.SKULL_PLINTH + 2, maps.FLOOR, sz),
		"under the gallery": (20, maps.FLOOR, h["z1"] - 2),
		"gallery, north side": (20, deck, h["z1"] - 1),
		"gallery, east side": (h["x1"] - 2, deck, maps.HALL_AXIS_Z),
		"gallery, south side": (20, deck, h["z0"] + 1),
		"behind the hall": (h["x1"] + 1, maps.FLOOR, maps.HALL_AXIS_Z),
	}


def cascade_landmarks() -> dict:
	t = maps.CASCADE_TIERS
	ex = maps.CASCADE_PATH_EAST_X[0] + 1
	wx = maps.CASCADE_PATH_WEST_X[0] + 1
	lo = maps.CASCADE_LOOKOUT
	marks = {
		"landing at the causeway": maps.CASCADE_SPAWN,
		"mushroom grove": (6, t[0]["top"] + 1, 45),
		"foot of the falls": (26, t[0]["top"] + 1, 40),
		"first terrace": (ex, t[1]["top"] + 1, t[1]["z0"] + 1),
		"second terrace": (ex, t[2]["top"] + 1, t[2]["z0"]),
		"on the lower bridge": (19, t[2]["top"] + 2, maps.CASCADE_BRIDGES[0][1]),
		"west bank of the second terrace": (13, t[2]["top"] + 1, 26),
		"third terrace, under the hanging flowers": (30, t[3]["top"] + 1, 20),
		"spring terrace": (wx, t[4]["top"] + 1, 12),
		"on the spring bridge": (19, t[4]["top"] + 2, maps.CASCADE_BRIDGES[1][1]),
		"the lookout": ((lo["x0"] + lo["x1"]) // 2, t[4]["top"] + 1, lo["z0"] + 1),
	}
	for index, (x, y, z, _) in enumerate(maps.CASCADE_RACKS):
		marks[f"beside bike rack {index + 1}"] = (x, y, z - 1)
	return marks


def christmas_landmarks() -> dict:
	cx, cz = maps.XMAS_TREE
	c = maps.XMAS_CABIN
	d0, _ = maps.XMAS_CABIN_DOOR_X
	px, pz = maps.XMAS_POND
	s = maps.XMAS_SLEIGH
	bt = maps.XMAS_BELL_TOWER
	stalls = maps.XMAS_STALLS
	gb = maps.XMAS_GINGERBREAD
	cellar = maps.XMAS_CELLAR
	return {
		"path at the causeway": maps.XMAS_SPAWN,
		"under the first arch": (maps.XMAS_ARCHES[0], maps.FLOOR, maps.XMAS_PATH_Z[0]),
		"under the second arch": (maps.XMAS_ARCHES[1], maps.FLOOR, maps.XMAS_PATH_Z[1]),
		"by the HOA holiday memo": (6, maps.FLOOR, maps.XMAS_PATH_Z[1]),
		"at the foot of the tree, west": (cx - 7, maps.FLOOR, cz),
		"at the foot of the tree, east": (cx + 7, maps.FLOOR, cz),
		"in the cabin door": (d0, maps.FLOOR, c["z0"]),
		"by the fire": (d0, maps.FLOOR, c["z1"] - 5),
		"on the frozen pond": (px, maps.FLOOR, pz),
		"beside the sleigh": (s["x0"] + 2, maps.FLOOR, s["z1"] + 2),
		"by the snowmen": (maps.XMAS_SNOWMEN[0][0] + 2, maps.FLOOR, maps.XMAS_SNOWMEN[0][1]),
		"east edge, onto the cliff spur": (39, maps.FLOOR, 20),
		# The second pass.
		"in the bell tower's door": (bt["x0"] + 2, maps.FLOOR, bt["z0"]),
		"in the belfry": (bt["x0"] + 1, maps.XMAS_BELFRY_DECK + 1, bt["z0"] + 2),
		"beside the toy train": (maps.XMAS_TRAIN_LOCO - 2, maps.FLOOR, maps.XMAS_TRAIN_Z + 2),
		"at the sweet stall": (stalls[0][0] + 2, maps.FLOOR, stalls[0][1] - stalls[0][2]),
		"at the toy stall": (stalls[1][0] + 2, maps.FLOOR, stalls[1][1] - stalls[1][2]),
		"in the gingerbread house": (maps.XMAS_GINGERBREAD_DOOR_X, maps.FLOOR, gb["z0"] + 1),
		"in the gingerbread cellar": (cellar["x0"] + 1, 1, cellar["z0"] + 1),
		"on the carousel": (maps.XMAS_CAROUSEL[0] - 1, maps.FLOOR, maps.XMAS_CAROUSEL[1] - 1),
		"by the toy shelves": (c["x1"] - 2, maps.FLOOR, c["z0"] + 4),
		"by the ice star": (maps.XMAS_ICE_STAR[0] + 1, maps.FLOOR, maps.XMAS_ICE_STAR[1] + 1),
	}


def wof_christmas_landmarks() -> dict:
	cx, cz = maps.WOF_XMAS_TREE
	st = maps.WOF_XMAS_STAGE
	d = maps.WOF_XMAS_DANCE
	cx0, cy0, cz0 = maps.WOF_XMAS_CONSOLE
	mx, _, mz, _ = maps.WOF_XMAS_MEMOS[1]
	ch = maps.WOF_XMAS_CHAPEL
	cp = maps.WOF_XMAS_CHECKPOINT
	co = maps.WOF_XMAS_CHORUS
	gs = maps.WOF_XMAS_GIFT_SHOP
	dr = maps.WOF_XMAS_DRESSING
	return {
		"walk at the causeway": maps.WOF_XMAS_SPAWN,
		"under the neon arch": (cx, maps.FLOOR, maps.WOF_XMAS_ARCH_Z),
		"between the mirror pillars": (cx, maps.FLOOR, maps.WOF_XMAS_PILLARS_Z[1]),
		"by the HOA holiday memo": (20, maps.FLOOR, 38),
		"before the burning tree": (cx, maps.FLOOR, cz + 7),
		"behind the burning tree": (cx, maps.FLOOR, cz - 7),
		"on the dance floor": ((d["x0"] + d["x1"]) // 2, maps.FLOOR, (d["z0"] + d["z1"]) // 2),
		"on the stage": ((st["x0"] + st["x1"]) // 2, maps.FLOOR + 1, st["z1"]),
		"at the console": (cx0, cy0, cz0 + 1),
		"by the dance floor's memo": (mx + 1, maps.FLOOR, mz),
		# The second pass.
		"in the neon chapel": (ch["x1"] - 2, maps.FLOOR, (ch["z0"] + ch["z1"]) // 2),
		"at the HOA checkpoint": (cp["x0"] + 1, maps.FLOOR, cp["z0"] - 1),
		"in the checkpoint's booth": (cp["x0"] + 1, maps.FLOOR, cp["z0"] + 1),
		"before the chorus line": (co["x1"] + 2, maps.FLOOR, (co["z0"] + co["z1"]) // 2),
		"by the champagne tower": (maps.WOF_XMAS_CHAMPAGNE[0] - 3, maps.FLOOR,
			maps.WOF_XMAS_CHAMPAGNE[1]),
		"by the melting snowman": (maps.WOF_XMAS_SNOWMAN[0] - 2, maps.FLOOR,
			maps.WOF_XMAS_SNOWMAN[1]),
		"in the burnt gift shop": (gs["x0"] + 2, maps.FLOOR, gs["z0"] + 3),
		"in the dressing room": (dr["x0"] + 2, maps.FLOOR + 1, (dr["z0"] + dr["z1"]) // 2),
		"at the stage door": (dr["x1"] - 2, maps.FLOOR, dr["z1"] + 2),
		"at the chimney's barrier": (maps.WOF_XMAS_CHIMNEY[0], maps.FLOOR,
			maps.WOF_XMAS_CHIMNEY[1] + 4),
	}


def cliff_rim_landmarks() -> dict:
	return {
		"entrance": maps.CLIFF_SPAWN,
		"first balcony": (19, 7, 16),
		"lower switchback balcony": (19, 9, 27),
		"tunnel in the cliff": (9, 11, 16),
		"upper switchback balcony": (19, 14, 4),
		"final glass lip": (22, 19, 27),
	}


def sky_arches_landmarks() -> dict:
	marks = {"landing at the causeway": maps.SKY_SPAWN}
	for index, arch in enumerate(maps.SKY_ARCHES):
		marks[f"foot of arch {index + 1}"] = maps.sky_arch_stand(index, 0)
		marks[f"middle of arch {index + 1}"] = maps.sky_arch_stand(index, arch["length"] // 2)
		marks[f"head of arch {index + 1}"] = maps.sky_arch_stand(index, arch["length"] - 1)
	terrace, glass, crown = maps.SKY_TERRACE, maps.SKY_GLASS, maps.SKY_CROWN
	marks["terrace"] = (23, terrace["deck"] + 1, 4)
	marks["glass floor, over the middle"] = (24, glass["deck"] + 1, 24)
	marks["crown, beside the beacon"] = (3, crown["deck"] + 1, 24)
	return marks


def slot_canyon_landmarks() -> dict:
	rim = maps.CANYON_RIM + 1
	return {
		"the narrows' mouth": maps.CANYON_SPAWN,
		"under the first shaft": (maps.canyon_centre(24), maps.FLOOR, 24),
		"under the open slit": (maps.canyon_centre(16), maps.FLOOR, 16),
		"gorge floor": (8, maps.FLOOR, 5),
		"foot of the ledge trail": (11, maps.FLOOR, 13),
		"buried run": (14, maps.CANYON_RUNS[1][4] + 3, 6),
		"top of the ledge trail": (11, rim - 1, 1),
		"east rim": (14, rim, 5),
		"middle of the glass bridge": (8, rim, 7),
		"west rim": (2, rim, 10),
		"lookout": (2, maps.CANYON_LOOKOUT["deck"] + 1, 2),
		"on the skylight": (maps.canyon_centre(24), rim, 24),
	}


def crater_rim_deck(name: str) -> tuple[int, int, int]:
	"""A cell to stand on, in the middle of a platform's deck."""
	_, axis, tip = next(p for p in maps.RC_PLATFORMS if p[0] == name)
	cells = maps.rc_deck(axis, tip)
	xs = sorted({c[0] for c in cells})
	zs = sorted({c[1] for c in cells})
	x, z = xs[len(xs) // 2], zs[len(zs) // 2]
	assert_true((x, z) in cells, f"the {name} deck has no middle cell")
	return (x, cells[(x, z)] + 1, z)


def crater_rim_landmarks() -> dict:
	bridge_x = maps.RC_BRIDGE_X[0] + 1
	mid_z = int(maps.RC_VENT[1])
	level = maps.RC_BRIDGE_LEVEL + 1
	return {
		"trailhead": maps.RC_SPAWN,
		"east platform": crater_rim_deck("east"),
		"north platform": crater_rim_deck("north"),
		"west platform": crater_rim_deck("west"),
		"south platform": crater_rim_deck("south"),
		"middle of the glass bridge": (bridge_x, level, mid_z),
		"bridge, north foot": (bridge_x, level, maps.RC_BRIDGE_Z[1]),
		"bridge, south foot": (bridge_x, level, maps.RC_BRIDGE_Z[0]),
	}


def storm_coast_landmarks() -> dict:
	marks = {"east meadow": maps.SC_SPAWN}
	for name, rows, _, _ in maps.SC_OVERLOOKS:
		deck = maps.sc_overlook_deck(name)
		west = min(x for x, _ in deck)
		z = (rows[0] + rows[1]) // 2
		marks[name + " overlook, at the rail"] = (west + 1, deck[(west + 1, z)] + 1, z)
	marks["path, north end"] = (maps.sc_centre(maps.SC_PATH_TOP), maps.FLOOR, maps.SC_PATH_TOP)
	marks["path, south end"] = (maps.sc_centre(1), maps.SC_PROFILE[1] + 1, 1)
	marks["cove beach"] = (maps.SC_COVE_EDGE + 1, maps.FLOOR, 33)
	marks["jetty, before the break"] = (maps.SC_JETTY["gap"][1] + 1, maps.FLOOR, 33)
	return marks


def crystal_tower_landmarks() -> dict:
	marks = {
		"the walk in": maps.CT_SPAWN,
		"inside the door": (9, maps.FLOOR, 13),
		"foot of the well": (12, maps.FLOOR, 12),
	}
	for turn in range(maps.CT_TURNS):
		for index, side in enumerate(maps.CT_SIDES):
			x, z = maps.CT_CORNERS[side]
			base = maps.ct_base(turn, index)
			marks[f"turn {turn + 1}, {side} corner landing"] = (x + 1, base + 1, z + 1)
	for window in maps.ct_windows():
		run = maps.ct_run_cells(window["side"], 2)
		x, z = run[0]
		_, y = maps.ct_tread(window["turn"], maps.CT_SIDES.index(window["side"]), 2)
		marks[f"turn {window['turn'] + 1}, {window['side']} window"] = (x, y + 1, z)
	crown = maps.CT_CROWN + 1
	marks["crown, on the oculus"] = (12, crown, 12)
	marks["crown, far corner"] = (16, crown, 16)
	return marks


def alpine_ridge_landmarks() -> dict:
	mid = maps.AR_MID
	tread = maps.AR_TREAD
	a, b, al = maps.AR_PLATFORM_A, maps.AR_PLATFORM_B, maps.AR_ALCOVE
	bridge_lo, bridge_hi = maps.AR_BRIDGE
	return {
		"the walk in": maps.AR_SPAWN,
		"foot of the climb": (maps.AR_CLIMB[1], tread[maps.AR_CLIMB[1]] + 1, mid),
		"top of the climb": (maps.AR_CLIMB[0], tread[maps.AR_CLIMB[0]] + 1, mid),
		"first platform, on the compass": (24, a["deck"] + 1, mid),
		"first platform, south rail": (24, a["deck"] + 1, a["z0"] + 1),
		"alcove, at the mouth": ((al["x0"] + al["x1"]) // 2, maps.AR_SADDLE_Y + 1, al["z1"]),
		"alcove, on the bench": (al["x0"] + 1, maps.AR_SADDLE_Y + 2, al["z0"] + 1),
		"bridge, east foot": (bridge_hi, maps.AR_SADDLE_Y + 1, mid),
		"bridge, middle": ((bridge_lo + bridge_hi) // 2, maps.AR_SADDLE_Y + 1, mid),
		"bridge, west foot": (bridge_lo, maps.AR_SADDLE_Y + 1, mid),
		"the stair up to the far summit": (maps.AR_RISE[0], tread[maps.AR_RISE[0]] + 1, mid),
		"far platform": (3, b["deck"] + 1, mid),
		"far platform, north rail": (3, b["deck"] + 1, b["z1"] - 1),
	}


# Every map in the pack, and what it has to deliver. A map the generator
# builds but this table does not name fails test_every_map_has_landmarks: the
# flood-fill is the acceptance test, so it is not optional for a new one.
LANDMARKS = {
	"map_halloween": lambda schem: halloween_landmarks(),
	"map_snow_mountain": snow_landmarks,
	"map_fruit_garden": lambda schem: fruit_landmarks(),
	"map_lighthouse_tide": lambda schem: lighthouse_landmarks(),
	"map_crystal_bazaar": lambda schem: bazaar_landmarks(),
	"map_smoke_caldera": lambda schem: caldera_landmarks(),
	"map_rainbow_storm": lambda schem: rainbow_landmarks(),
	"map_around_arena": lambda schem: arena_landmarks(),
	"map_halloween_storm": lambda schem: storm_chapel_landmarks(),
	"map_cabaret": lambda schem: cabaret_landmarks(),
	"map_concert_arena": lambda schem: concert_landmarks(),
	"map_laser_serpent": lambda schem: serpent_landmarks(),
	"map_mirror_hall": lambda schem: mirror_landmarks(),
	"map_waterfall_cascade": lambda schem: cascade_landmarks(),
	"map_christmas": lambda schem: christmas_landmarks(),
	"map_wof_christmas": lambda schem: wof_christmas_landmarks(),
	"map_cliff_rim": lambda schem: cliff_rim_landmarks(),
	"map_sky_arches": lambda schem: sky_arches_landmarks(),
	"map_slot_canyon": lambda schem: slot_canyon_landmarks(),
	"map_crater_rim": lambda schem: crater_rim_landmarks(),
	"map_storm_coast": lambda schem: storm_coast_landmarks(),
	"map_crystal_tower": lambda schem: crystal_tower_landmarks(),
	"map_alpine_ridge": lambda schem: alpine_ridge_landmarks(),
}

# Both arenas' trusses, for the checks that hold for either:
# (schematic, map id, truss edge, truss y).
ARENAS = (
	("map_around_arena", "around_arena", maps.TRUSS_EDGE, maps.TRUSS_Y),
	("map_concert_arena", "concert_arena", maps.CONCERT_EDGE, maps.CONCERT_TRUSS_Y),
)


def test_every_map_has_landmarks() -> None:
	for spec in maps.SPECS:
		assert_true(spec.name in LANDMARKS,
			f"{spec.name} has no landmarks in test_luanti_web_maps.py; say what a "
			"visitor has to be able to walk to")
	assert_true(set(LANDMARKS) <= {spec.name for spec in maps.SPECS},
		"LANDMARKS names a map the generator does not build")


def test_reachability() -> None:
	built = maps.schematics()
	for spec in maps.SPECS:
		name = spec.name
		landmarks = LANDMARKS[name](built[name])
		world = World(built[name])
		seen = world.reachable(spec.spawn)
		for label, cell in landmarks.items():
			assert_true(cell in seen,
				f"{name}: cannot walk from the spawn to the {label} at {cell} "
				f"(node {world.at(*cell)!r}, floor "
				f"{world.at(cell[0], cell[1] - 1, cell[2])!r})")


def test_cliff_rim_overlooks() -> None:
	world = World(maps.build_cliff_rim().to_schematic())
	for x, y, z in ((19, 7, 16), (19, 9, 27), (19, 14, 4), (22, 19, 27)):
		assert_true(world.at(x, y - 1, z) == maps.GLASS,
			f"cliff overlook at {(x, y, z)} has no glass floor")
		assert_true(all(not world.solid(x, below, z) for below in range(4, y - 1)),
			f"cliff overlook at {(x, y, z)} is not suspended over the chasm")
	assert_true(world.at(9, 14, 16) == maps.BASALT,
		"the middle switchback should pass through the cliff")
	for y in (5, 15):
		assert_true(world.at(16, y, 10) == maps.BASALT,
			"the outer switchbacks should pass through rock overhangs")
		assert_true(world.at(16, y, 16) == maps.AIR,
			"the outer switchbacks should re-emerge to a view")


def param2_at(schem, x: int, y: int, z: int) -> int:
	return schem.param2[node_index(schem.size[0], schem.size[1], x, y, z)]


def test_sky_arches_spiral_up() -> None:
	"""Four platforms, each higher and smaller than the last, joined by three
	arches that are one node thick and climb in single steps, stairs facing
	the way they are climbed."""
	schem = maps.schematics()["map_sky_arches"]
	world = World(schem)
	platforms = maps.SKY_PLATFORMS
	areas = [(p["x1"] - p["x0"] + 1) * (p["z1"] - p["z0"] + 1) for p in platforms]
	assert_true(areas == sorted(areas, reverse=True) and len(set(areas)) == len(areas),
		f"the platforms' areas are {areas}; each should be smaller than the one below")
	decks = [p["deck"] for p in platforms]
	assert_true(decks[0] == maps.SURFACE,
		"the landing is not level with the causeway's paving")
	assert_true(all(b - a == maps.SKY_RISE for a, b in zip(decks, decks[1:])),
		f"the decks are at {decks}; each should be {maps.SKY_RISE} above the last")
	for p in platforms:
		for x in range(p["x0"], p["x1"] + 1):
			for z in range(p["z0"], p["z1"] + 1):
				assert_true(world.solid(x, p["deck"], z),
					f"there is a hole in the deck at ({x}, {p['deck']}, {z})")
				for y in range(p["deck"] + 1, p["deck"] + 3):
					assert_true(not world.solid(x, y, z) or (x, z) in
						{(c, d) for c, d in maps.edge_cells(p)} | {(4, 24), (4, 4)},
						f"head room is blocked at ({x}, {y}, {z})")

	facing = {("x", 1): maps.EAST, ("x", -1): maps.WEST,
		("z", 1): maps.NORTH, ("z", -1): maps.SOUTH}
	half = {maps.BRICK_SLAB, maps.BRICK_STAIR}
	for index, arch in enumerate(maps.SKY_ARCHES):
		nodes = maps.sky_arch_nodes(index)
		assert_true(len(nodes) == arch["length"], f"arch {index + 1} has the wrong length")
		heights = [y for _, y in nodes]
		assert_true(heights == sorted(heights),
			f"arch {index + 1} goes back down: {heights}")
		assert_true(heights[0] - arch["src"]["deck"] in (0, 1)
			and heights[-1] == arch["dst"]["deck"],
			f"arch {index + 1} does not meet its decks: {heights}")
		for column, (kind, y) in enumerate(nodes):
			rise = y - (heights[column - 1] if column else arch["src"]["deck"])
			assert_true(rise in (0, 1), f"arch {index + 1} climbs {rise} at column {column}")
			for across in (-1, 0, 1):
				x, z = maps.sky_arch_cell(index, column, across)
				node = world.at(x, y, z)
				assert_true(node in (maps.BRICK, *half),
					f"arch {index + 1} column {column} is {node!r} at {(x, y, z)}")
				# A step up has to be onto something a walker climbs: a slab or a
				# stair, never a full block they would have to jump.
				if rise == 1:
					assert_true(node in half,
						f"arch {index + 1} steps up onto {node!r} at column {column}")
				if node == maps.BRICK_STAIR:
					assert_true(param2_at(schem, x, y, z) == facing[(arch["axis"], arch["step"])],
						f"the stair at {(x, y, z)} does not rise the way arch {index + 1} is climbed")
				# One node thick: nothing under it.
				assert_true(not world.solid(x, y - 1, z),
					f"arch {index + 1} is not thin at {(x, y, z)}: {world.at(x, y - 1, z)!r} under it")
				# And head room over it, ring or no ring.
				assert_true(not world.solid(x, y + 1, z) and not world.solid(x, y + 2, z),
					f"arch {index + 1} has no head room at {(x, y, z)}")

	# The route is walked, not flown: up through every platform to the crown in
	# a minute at a walking pace of four nodes a second, with the rest of the
	# three minutes left over to look.
	crown = (3, maps.SKY_CROWN["deck"] + 1, 24)
	steps = world.walk_distances(maps.SKY_SPAWN).get(crown)
	assert_true(steps is not None, f"nobody can walk from the landing to the crown at {crown}")
	assert_true(40 <= steps <= 240,
		f"the crown is {steps} steps from the landing; the walk should be short but not trivial")


def test_sky_arches_glass_floor_is_over_nothing() -> None:
	"""One platform has a glass floor, and under that glass there is air all
	the way to the sea: nothing but a plumb line hung from the middle."""
	schem = maps.schematics()["map_sky_arches"]
	world = World(schem)
	p = maps.SKY_GLASS
	glass = [(x, z) for x in range(p["x0"], p["x1"] + 1) for z in range(p["z0"], p["z1"] + 1)
		if world.at(x, p["deck"], z) == maps.GLASS]
	assert_true(len(glass) == 5 * 5,
		f"{len(glass)} glass cells in the glass platform's deck; the floor is 5 x 5")
	for x in range(p["x0"] + 1, p["x1"]):
		for z in range(p["z0"] + 1, p["z1"]):
			assert_true(world.at(x, p["deck"], z) == maps.GLASS,
				f"the glass floor is {world.at(x, p['deck'], z)!r} at ({x}, {z})")
			for y in range(maps.SURFACE, p["deck"]):
				if (x, z) == (24, 24) and y >= p["deck"] - 5:
					continue
				assert_true(not world.solid(x, y, z),
					f"something is under the glass at ({x}, {y}, {z}): {world.at(x, y, z)!r}")
	assert_true(world.at(24, p["deck"] - 1, 24) == maps.FENCE
		and world.at(24, p["deck"] - 5, 24) == maps.CRYSTAL,
		"the plumb line under the glass floor is missing its crystal")
	# The glass floor is the one platform with a glass deck: the others are stone.
	for other in maps.SKY_PLATFORMS:
		if other is not p:
			assert_true(all(world.at(x, other["deck"], z) != maps.GLASS
				for x in range(other["x0"], other["x1"] + 1)
				for z in range(other["z0"], other["z1"] + 1)),
				"a second platform has a glass floor")


def test_sky_arches_chase_up_the_route() -> None:
	"""A crystal at the crown of every ring, a chase controller over it, and
	the places in the loop climbing in the order a visitor meets them, so the
	pulse of light runs up the arches ahead of whoever is crossing."""
	schem = maps.schematics()["map_sky_arches"]
	world = World(schem)
	controllers = chase_controllers(schem)
	places = maps.sky_hoop_places()
	crowns = []
	for index in range(len(maps.SKY_ARCHES)):
		for column, place in zip(maps.sky_hoop_columns(index), places[index]):
			x, y, z = maps.sky_arch_cell(index, column)[0], maps.sky_arch_nodes(index)[column][1], \
				maps.sky_arch_cell(index, column)[1]
			assert_true(world.at(x, y + 3, z) == maps.CRYSTAL_DIM,
				f"ring {place} has {world.at(x, y + 3, z)!r} at its crown, not a crystal")
			assert_true(controllers.get((x, y + 4, z)) == place % 8,
				f"ring {place} has no chase controller of its place at {(x, y + 4, z)}")
			for side in (-2, 2):
				lx, lz = maps.sky_arch_cell(index, column, side)
				assert_true(world.at(lx, y + 1, lz) == maps.LANTERN,
					f"ring {place} has no lantern at its shoulder {(lx, y + 1, lz)}")
			crowns.append((x, y + 4, z))
	assert_true(set(controllers) == set(crowns),
		"a chase controller stands somewhere other than over a ring's crystal")
	flat = [place for per_arch in places for place in per_arch]
	assert_true(flat == sorted(set(flat)), f"the rings' places {flat} do not climb")
	assert_true(len(flat) >= 8 and {place % 8 for place in flat} == set(range(8)),
		f"the loop of {len(flat)} rings has gaps: {sorted({p % 8 for p in flat})}")
	# The first ring is the first light a visitor meets; the last is on the
	# arch to the crown.
	assert_true(places[0][0] == 0, "the chase does not start at the landing's arch")


def test_sky_arches_are_mostly_air() -> None:
	"""A compact footprint, a tall box, and almost nothing in it but sea, sky
	and thin structure: the view is the content."""
	schem = maps.schematics()["map_sky_arches"]
	world = World(schem)
	built = sum(1 for y in range(maps.SURFACE, world.sy) for x in range(world.sx)
		for z in range(world.sz) if world.at(x, y, z) != "air")
	volume = world.sx * (world.sy - maps.SURFACE) * world.sz
	assert_true(built / volume < 0.04,
		f"{built} of {volume} cells above the sea are built ({built / volume:.1%}); "
		"the arches should be thin")
	# Every platform above the landing floats: air below its rock, down to the water.
	for p in maps.SKY_PLATFORMS[1:]:
		cx, cz = (p["x0"] + p["x1"]) // 2, (p["z0"] + p["z1"]) // 2
		below = [world.at(cx + dx, y, cz + dz)
			for dx in (0, 1) for dz in (0, 1) for y in range(maps.SURFACE, p["deck"] - 6)]
		assert_true(all(name == "air" for name in below),
			f"the platform at deck {p['deck']} has something under it: "
			f"{sorted(set(below) - {'air'})}")


def test_slot_canyon_reveal() -> None:
	"""Dark floor, then shafts, then the rim: the narrows are roofed except
	where a shaft cuts through, each shaft is wider than the last, the gorge
	is open to the sky, and the walk is up and through."""
	schem = maps.schematics()["map_slot_canyon"]
	world = World(schem)
	shafts = {z: maps.canyon_centre(centre) for centre, _, hz, _ in maps.CANYON_SHAFTS
		for z in range(centre - hz, centre + hz + 1)}
	for z in range(*maps.CANYON_NARROWS_Z):
		cx = maps.canyon_centre(z)
		roofed = any(world.solid(cx, y, z)
			for y in range(maps.CANYON_SLOT_TOP + 1, maps.CANYON_RIM + 1))
		if z in shafts:
			assert_true(all(not world.solid(shafts[z], y, z)
				for y in range(maps.CANYON_SLOT_TOP + 1, maps.CANYON_RIM)),
				f"the shaft at z {z} does not reach from the floor to the rim")
		else:
			assert_true(roofed, f"the narrows are open to the sky at z {z}")
	sizes = [(2 * hx + 1) * (2 * hz + 1) for _, hx, hz, _ in maps.CANYON_SHAFTS]
	assert_true(sizes == sorted(sizes) and len(set(sizes)) == len(sizes),
		f"the shafts {sizes} should widen towards the gorge")
	g = maps.CANYON_GORGE
	for z in range(g["z0"], g["z1"] + 1):
		for x in range(g["x0"], g["x1"] + 1):
			above = [world.at(x, y, z) for y in range(maps.FLOOR, world.sy)]
			assert_true(all(n in ("air", maps.GLASS, maps.FENCE) for n in above),
				f"the gorge is not open to the sky at ({x}, {z}): {set(above)}")
	# The middle run of the trail is buried: rock between it and the gorge.
	x0, x1, za, zb, y0 = maps.CANYON_RUNS[1]
	for z, y, _ in maps.canyon_run_cells(maps.CANYON_RUNS[1]):
		if z in (1, 12):
			continue
		assert_true(world.solid(13, y + 1, z) or world.at(13, y + 2, z) == maps.GLASS,
			f"the buried run is open to the gorge at z {z}")
	# Crystals and moss in the walls, and a chase that runs into the canyon.
	names = collections.Counter(schem.names[c] for c in schem.content)
	assert_true(names[maps.CRYSTAL] >= 10 and names[maps.GLOW_MOSS] >= 10,
		f"too few veins: {names[maps.CRYSTAL]} crystals, {names[maps.GLOW_MOSS]} moss")
	controllers = chase_controllers(schem)
	for place, (z, side) in enumerate(maps.CANYON_ALCOVES):
		x = maps.canyon_centre(z) + 2 * side
		assert_true(world.at(x, maps.FLOOR, z) == maps.CRYSTAL_DIM
			and controllers.get((x, maps.FLOOR + 1, z)) == place % 8,
			f"alcove {place} at z {z} has no crystal under its controller")
	assert_true(len(controllers) == len(maps.CANYON_ALCOVES), "a stray chase controller")
	# Walked in about three minutes, with most of it spent looking.
	steps = World(schem).walk_distances(maps.CANYON_SPAWN)
	lookout = (2, maps.CANYON_LOOKOUT["deck"] + 1, 2)
	assert_true(lookout in steps and 40 <= steps[lookout] <= 240,
		f"the lookout is {steps.get(lookout)} steps from the mouth")


def test_crater_rim_circuit() -> None:
	"""The whole rim can be walked, it rolls up and down as it goes, and the
	four platforms stand at four different heights."""
	schem = maps.schematics()["map_crater_rim"]
	world = World(schem)
	steps = world.walk_distances(maps.RC_SPAWN)
	# Every ten degrees of bearing has a reachable cell on the crest's tread.
	bins = collections.defaultdict(list)
	crest = set()
	for (x, y, z), distance in steps.items():
		radius, bearing = maps.rc_polar(x, z)
		if maps.RC_RIM_IN <= radius <= maps.RC_RIM_OUT \
				and abs(y - 1 - maps.rc_crest(bearing)) <= 1:
			bins[int(bearing // 10)].append(distance)
			crest.add(y - 1)
	missing = sorted(set(range(36)) - set(bins))
	assert_true(not missing,
		f"the crest's walkway is broken at bearings {[b * 10 for b in missing]} degrees")
	assert_true(len(crest) >= 4, f"the crest only rises through {sorted(crest)}: it should roll")
	# Round the crest, never a drop of more than a node between neighbours, so
	# the walk is a walk everywhere on it.
	for (x, y, z) in steps:
		radius, bearing = maps.rc_polar(x, z)
		if not maps.RC_RIM_IN <= radius <= maps.RC_RIM_OUT or y - 1 != maps.rc_crest(bearing):
			continue
		for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
			n = (x + dx, z + dz)
			r2, b2 = maps.rc_polar(*n)
			if maps.RC_RIM_IN <= r2 <= maps.RC_RIM_OUT:
				assert_true(abs(maps.rc_crest(bearing) - maps.rc_crest(b2)) <= 1,
					f"the crest steps {abs(maps.rc_crest(bearing) - maps.rc_crest(b2))} "
					f"nodes between ({x}, {z}) and {n}")
	# Four platforms, four levels, each over the drop.
	levels = {}
	for name, axis, tip in maps.RC_PLATFORMS:
		cells = maps.rc_deck(axis, tip)
		levels[name] = set(cells.values())
		assert_true(len(levels[name]) == 1, f"the {name} deck is not level")
		level = next(iter(levels[name]))
		over = [c for c in cells if maps.rc_polar(*c)[0] < maps.RC_RIM_IN
			and maps.rc_height(*c) < level]
		assert_true(len(over) >= 6, f"the {name} deck hardly stands out over the crater")
	assert_true(len({next(iter(v)) for v in levels.values()}) == 4,
		f"the platforms' levels are {levels}: they should all be different")
	spread = max(next(iter(v)) for v in levels.values()) - min(next(iter(v)) for v in levels.values())
	assert_true(1 <= spread <= 5, f"the platforms differ by {spread} nodes: slightly, please")
	# A walk of about three minutes: a lap is not a stroll, nor a trek.
	farthest = max(min(steps_) for steps_ in bins.values())
	assert_true(40 <= farthest <= 240, f"the farthest rim point is {farthest} steps away")


def test_crater_rim_glass_bridge() -> None:
	"""One glass bridge, across part of the crater and not all of it, with
	nothing under it but the drop."""
	schem = maps.schematics()["map_crater_rim"]
	world = World(schem)
	level = maps.RC_BRIDGE_LEVEL
	x0, x1 = maps.RC_BRIDGE_X
	glass = [(x, z) for x in range(x0, x1 + 1) for z in range(maps.RC_BRIDGE_Z[0], maps.RC_BRIDGE_Z[1] + 1)
		if world.at(x, level, z) == maps.GLASS]
	rows = {z for _, z in glass}
	assert_true(len(rows) >= 10, f"the glass bridge is only {len(rows)} nodes long")
	assert_true(rows == set(range(min(rows), max(rows) + 1)), "the glass bridge has a gap")
	for x, z in glass:
		assert_true(maps.rc_polar(x, z)[0] < maps.RC_RIM_IN,
			f"glass at ({x}, {z}) is not over the crater")
		# Always a real drop under it, and over the basin nothing at all down to
		# the lava (bar the spires, which stop well short of the glass).
		first = maps.RC_FLOOR + 4 if maps.rc_polar(x, z)[0] < maps.RC_BASIN else level - 3
		below = [world.at(x, y, z) for y in range(first, level)]
		assert_true(all(n == maps.AIR for n in below),
			f"there is something under the glass bridge at ({x}, {z}): {sorted(set(below))}")
	# It does not cross the whole crater: its ends are on the crest.
	assert_true(all(maps.rc_polar(x0 + 1, z)[0] >= maps.RC_RIM_IN
		for z in (maps.RC_BRIDGE_Z[0], maps.RC_BRIDGE_Z[1])),
		"the bridge's feet are not on the crest")
	# Fenced along both sides where it is over the drop, and no glass anywhere
	# else in the pack of the map but the platforms' tips and the bridge.
	for z in rows:
		for x in (x0, x1):
			if (x - 1 if x == x1 else x + 1, z) in glass or world.at(x, level + 1, z) == maps.FENCE:
				continue
			assert_true(world.at(x, level, z) != maps.GLASS or world.at(x, level + 1, z) == maps.FENCE,
				f"the bridge's edge at ({x}, {z}) has no rail")
	# Both feet are at the bridge's own level and walkable from the spawn.
	steps = world.walk_distances(maps.RC_SPAWN)
	for z in (maps.RC_BRIDGE_Z[0], maps.RC_BRIDGE_Z[1]):
		assert_true((x0 + 1, level + 1, z) in steps, f"the bridge's foot at z {z} is unreachable")


def test_crater_rim_lava_flickers() -> None:
	"""A lava lake in the middle, a flicker controller over about one cell in
	three of it, and lamp posts chasing round the crest."""
	schem = maps.schematics()["map_crater_rim"]
	world = World(schem)
	lava = [(x, z) for x in range(world.sx) for z in range(world.sz)
		if world.at(x, maps.RC_FLOOR, z) in (maps.LAVA, maps.LAVA_CRUST)]
	assert_true(len(lava) >= 60, f"the lava lake is only {len(lava)} nodes")
	for x, z in lava:
		assert_true(maps.rc_polar(x, z)[0] <= maps.RC_LAVA + 0.01,
			f"lava at ({x}, {z}) is outside the lake")
	flicker = [(x, z) for x, z in lava if world.at(x, maps.RC_FLOOR + 1, z) == maps.FLICKER]
	assert_true(len(lava) // 5 <= len(flicker) <= len(lava) // 2,
		f"{len(flicker)} flicker controllers over {len(lava)} lava nodes")
	for x, y, z in ((x, y, z) for x in range(world.sx) for y in range(world.sy)
			for z in range(world.sz) if world.at(x, y, z) == maps.FLICKER):
		below = world.at(x, y - 1, z)
		assert_true(below in (maps.LAVA, maps.JACK, maps.PUMPKIN),
			f"a flicker controller at {(x, y, z)} is over {below}")
	# The lamp posts: a lantern under a chase controller, a place in param2,
	# every one on the crest.
	controllers = chase_controllers(schem)
	assert_true(len(controllers) >= 8, f"only {len(controllers)} lamp posts on the crest")
	for (x, y, z), place in controllers.items():
		assert_true(world.at(x, y - 1, z) == maps.LANTERN,
			f"the chase controller at {(x, y, z)} has no lantern under it")
		radius, bearing = maps.rc_polar(x, z)
		assert_true(maps.RC_RIM_IN <= radius <= maps.RC_RIM_OUT
			and y - 3 == maps.rc_crest(bearing),
			f"the lamp post at {(x, z)} is not on the crest")
		assert_true(place == int(bearing // 22.5) % 8,
			f"the lamp post at {(x, z)} carries place {place}, not its bearing's")
	assert_true(len({p for p in controllers.values()}) == 8,
		"the lamps do not use every place in the loop")


def test_storm_coast_path_climbs_and_drops() -> None:
	"""The cliff path rises and falls more than once, a node at a time on a
	stair facing the way it is climbed, and is a walk of minutes, not seconds."""
	world = World(maps.schematics()["map_storm_coast"])
	steps = world.walk_distances(maps.SC_SPAWN)
	profile = [maps.SC_PROFILE[z] for z in range(maps.SC_PATH_TOP, -1, -1)]
	changes = [b - a for a, b in zip(profile, profile[1:]) if b != a]
	flips = sum(1 for a, b in zip(changes, changes[1:]) if a * b < 0)
	assert_true(flips >= 2, f"the path only changes direction {flips} times; it should climb and drop")
	assert_true(max(profile) - min(profile) >= 8, f"the path only spans {min(profile)}..{max(profile)}")
	for z in range(0, maps.SC_PATH_TOP + 1):
		cx, tread = maps.sc_centre(z), maps.SC_PROFILE[z]
		assert_true(abs(tread - maps.SC_PROFILE.get(z + 1, tread)) <= 1,
			f"the path jumps more than a node at row {z}")
		for x in range(cx - 1, cx + 2):
			# Row 0 carries the rail across the path's south end.
			assert_true(z == 0 or (x, tread + 1, z) in steps,
				f"the path at ({x}, {z}) is unreachable")
			node = world.at(x, tread, z)
			lower = [n for n in (z - 1, z + 1) if maps.SC_PROFILE.get(n, tread) < tread]
			if lower:
				assert_true(node == maps.BRICK_STAIR, f"no stair up onto row {z} at x {x}")
	south_end = (maps.sc_centre(1), maps.SC_PROFILE[1] + 1, 1)
	assert_true(40 <= steps[south_end] <= 160,
		f"the far end of the path is {steps[south_end]} steps from the causeway")


def test_storm_coast_overlooks_are_railed() -> None:
	"""Three overlooks at three heights, each out over the water, railed on
	every side but the path's, and the southern one partly glass."""
	world = World(maps.schematics()["map_storm_coast"])
	levels = set()
	for name, rows, _, _ in maps.SC_OVERLOOKS:
		deck = maps.sc_overlook_deck(name)
		level = next(iter(deck.values()))
		levels.add(level)
		west = min(x for x, _ in deck)
		for z in range(rows[0], rows[1] + 1):
			assert_true(world.at(west, level + 1, z) in (maps.FENCE, maps.COLUMN),
				f"the {name} has no rail at its tip, row {z}")
		for x in range(west, max(x for x, _ in deck) + 1):
			for z in rows:
				assert_true(world.at(x, level + 1, z) in (maps.FENCE, maps.COLUMN),
					f"the {name} has no rail along row {z} at x {x}")
		over = [(x, z) for x, z in deck if x < maps.sc_edge(z)]
		assert_true(len(over) >= 12, f"the {name} hardly stands out from the cliff")
		for x, z in over:
			assert_true(world.at(x, maps.SURFACE - 1, z) in (maps.WATER, maps.STONE),
				f"the {name} at ({x}, {z}) is not over the sea")
	assert_true(len(levels) == 3, f"the overlooks' levels are {sorted(levels)}")
	deck = maps.sc_overlook_deck("glass platform")
	glass = [(x, z) for (x, z), y in deck.items() if world.at(x, y, z) == maps.GLASS]
	solid = [(x, z) for (x, z), y in deck.items() if world.at(x, y, z) != maps.GLASS]
	assert_true(len(glass) >= 8 and len(solid) > len(glass),
		f"the glass platform has {len(glass)} glass and {len(solid)} solid cells: partly glass")
	for x, z in glass:
		y = deck[(x, z)]
		below = [world.at(x, b, z) for b in range(maps.SURFACE, y)]
		assert_true(all(n == maps.AIR for n in below),
			f"something stands under the glass at ({x}, {z}): {sorted(set(below))}")


def test_storm_coast_rods_are_offshore() -> None:
	"""Every rod stands off the path, so the bolts never land on a visitor,
	and the wreck and the jetty are there to be looked down on."""
	world = World(maps.schematics()["map_storm_coast"])
	seen = world.reachable(maps.SC_SPAWN)
	for x, y, z in maps.SC_RODS:
		assert_true(world.at(x, y, z) == maps.FENCE, f"no rod post at {(x, y, z)}")
		assert_true(world.at(x, y - 1, z) == maps.GOLD, f"the rod at {(x, y, z)} has no gold cap")
		near = [c for c in seen if abs(c[0] - x) + abs(c[2] - z) <= 1 and c[1] >= y - 1]
		assert_true(not near, f"a visitor can stand right by the rod at {(x, y, z)}: {near[:3]}")
	hull = [(x, y, z) for x in range(world.sx) for y in range(1, 5) for z in range(world.sz)
		if abs(x - maps.SC_WRECK[0]) <= 3 and abs(z - maps.SC_WRECK[1]) <= 5
		and world.at(x, y, z) == maps.PLANKS]
	assert_true(len(hull) >= 30, f"the wreck is only {len(hull)} planks")
	north = maps.sc_overlook_deck("north point")
	assert_true(max(north.values()) - 4 >= 4, "the north point is not above the wreck")


def test_crystal_tower_stair_climbs() -> None:
	"""The stair climbs every side of every turn in single steps onto stairs
	that face the way they are climbed, reaches the crown in a walk of about a
	minute, and the tower is tall and narrow."""
	schem = maps.schematics()["map_crystal_tower"]
	world = World(schem)
	last = maps.SURFACE
	for turn in range(maps.CT_TURNS):
		for index, side in enumerate(maps.CT_SIDES):
			for slice_ in range(5):
				kind, y = maps.ct_tread(turn, index, slice_)
				assert_true(y - last in (0, 1), f"the stair climbs {y - last} at turn {turn + 1}, "
					f"{side} side, slice {slice_}")
				last = y
				if y <= maps.SURFACE:
					continue
				for x, z in maps.ct_run_cells(side, slice_):
					node = world.at(x, y, z)
					if kind == "U":
						assert_true(node == maps.BRICK_STAIR
							and param2_at(schem, x, y, z) == maps.CT_STAIR_FACING[side],
							f"no stair rising along the {side} side at {(x, y, z)}: {node!r}")
					else:
						assert_true(node == maps.BRICK, f"no tread at {(x, y, z)}: {node!r}")
			last = maps.ct_base(turn, index) + 2
	assert_true(last == maps.CT_CROWN, f"the stair tops out at {last}, not the crown's deck")
	sx, sy, sz = schem.size
	assert_true(sy > 1.5 * max(sx, sz), "the tower should be very vertical")
	crown = (16, maps.CT_CROWN + 1, 16)
	steps = world.walk_distances(maps.CT_SPAWN).get(crown)
	assert_true(steps is not None and 80 <= steps <= 300,
		f"the crown is {steps} steps from the walk in")
	# The well is open from the moss at its foot to the oculus.
	for y in range(maps.FLOOR + 1, maps.CT_CROWN):
		for x in range(12, 15):
			for z in range(12, 15):
				assert_true(world.at(x, y, z) == "air", f"the well is blocked at {(x, y, z)}")


def test_crystal_tower_windows_frame_views() -> None:
	"""Every window is three by three panes of glass in a gold frame, a chase
	crystal hangs inside it, its place counts up the stair, and outside it, in
	its line of sight, is the piece of the landscape it frames."""
	schem = maps.schematics()["map_crystal_tower"]
	world = World(schem)
	controllers = chase_controllers(schem)
	windows = maps.ct_windows()
	assert_true(len(windows) >= 12, f"only {len(windows)} windows")
	scenery = {maps.GLOW_FERN, maps.GLOW_SHROOM, maps.GLOW_MOSS, maps.CRYSTAL,
		maps.BRICK, maps.STONE}
	views = collections.Counter()
	for window in windows:
		side, c, y = window["side"], window["c"], window["y"]
		for lateral in range(c - 2, c + 3):
			for dy in range(-1, 4):
				x, z = maps.ct_frame(side, lateral, 0)
				edge = abs(lateral - c) == 2 or dy in (-1, 3)
				assert_true(world.at(x, y + dy, z) == (maps.GOLD if edge else maps.GLASS),
					f"the {side} window of turn {window['turn'] + 1} is broken at {(x, y + dy, z)}")
		place = window["place"]
		assert_true(sorted(v for k, v in controllers.items()
			if world.at(k[0], k[1] - 1, k[2]) == maps.CRYSTAL_DIM).count(place % 8) >= 1,
			f"no chase crystal of place {place % 8}")
		seen = set()
		for out in range(1, 8):
			for lateral in range(c - 4, c + 5):
				x, z = maps.ct_frame(side, lateral, out)
				for yy in range(maps.SURFACE, y + 5):
					node = world.at(x, yy, z)
					if node in scenery and not (window["view"] == "garden" and node == maps.STONE):
						seen.add(node)
		assert_true(seen, f"the {side} window of turn {window['turn'] + 1} frames nothing")
		views[window["view"]] += 1
	assert_true(set(views) == set(maps.CT_VIEWS), f"the windows frame {dict(views)}")
	places = [w["place"] for w in windows]
	assert_true(places == list(range(len(windows))), "the chase places do not climb the stair")


def test_crystal_tower_crown_is_railed() -> None:
	"""The crown is open, railed in glass all round, with a glass oculus over
	the well and the hatch the stair comes up through railed on its open sides."""
	world = World(maps.schematics()["map_crystal_tower"])
	y = maps.CT_CROWN
	w0, w1 = maps.CT_WALL
	for i in range(w0, w1 + 1):
		for x, z in ((i, w0), (i, w1), (w0, i), (w1, i)):
			assert_true(world.at(x, y + 1, z) == maps.GLASS, f"no glass rail at {(x, y + 1, z)}")
	lo, hi = maps.CT_WELL
	for x in range(lo, hi + 1):
		for z in range(lo, hi + 1):
			hatch = any(h["x0"] <= x <= h["x1"] and h["z0"] <= z <= h["z1"] for h in maps.CT_HATCH)
			assert_true(hatch or world.at(x, y, z) == maps.GLASS, f"the oculus is open at {(x, z)}")
	for x in range(w0 + 1, w1):
		for z in range(w0 + 1, w1):
			for dy in (1, 2, 3):
				node = world.at(x, y + dy, z)
				assert_true(node in ("air", maps.GLASS, maps.COLUMN, maps.LANTERN, maps.CRYSTAL)
					or (x, z) == (maps.CT_CENTRE, maps.CT_CENTRE),
					f"the crown is roofed or walled at {(x, y + dy, z)}: {node!r}")


def ridge_walk():
	"""The alpine ridge's schematic, its walker, and the walker's cells."""
	schem = maps.schematics()["map_alpine_ridge"]
	world = World(schem)
	return schem, world, world.walk_distances(maps.AR_SPAWN)


def test_alpine_ridge_climbs_in_half_steps() -> None:
	"""Going west the route only ever rises a node at a time, and every rise is
	a stair facing the way it is climbed, so nobody has to jump, and the whole
	walk is short enough to be a stroll with stops, not a trek."""
	schem, world, steps = ridge_walk()
	tread = maps.AR_TREAD
	rises = 0
	for x in range(1, schem.size[0]):
		assert_true(abs(tread[x - 1] - tread[x]) <= 1,
			f"the route jumps {tread[x - 1] - tread[x]} nodes between x {x} and {x - 1}")
		if tread[x - 1] > tread[x]:
			rises += 1
			for z in maps.ar_walk_rows():
				node = world.at(x - 1, tread[x - 1], z)
				facing = param2_at(schem, x - 1, tread[x - 1], z)
				assert_true(node == maps.SNOW_STAIR and facing == maps.WEST,
					f"no stair rising west at {(x - 1, tread[x - 1], z)}: {node!r} facing {facing}")
	assert_true(rises >= 9, f"the route only rises {rises} times")
	assert_true(tread[0] > tread[schem.size[0] - 1] + 6,
		"the far summit is not well above the landing")
	# Every cell of the walk, end to end, is reachable.
	# (Past x 2 is the flagpole and the rail at the end of the line.)
	for x in range(3, schem.size[0]):
		for z in maps.ar_walk_rows():
			assert_true((x, tread[x] + 1, z) in steps, f"the walk at {(x, z)} is unreachable")
	far = (3, maps.AR_PLATFORM_B["deck"] + 1, maps.AR_MID)
	assert_true(30 <= steps[far] <= 80, f"the far summit is {steps[far]} steps from the walk in")


def test_alpine_ridge_bridge_is_over_open_water() -> None:
	"""The ice bridge is nine nodes of ice, three wide and one thick, with the
	sea a long way down on both sides and nothing to hold: no rail, nothing under
	it but a few icicles, nothing over it, and clear air to either side."""
	schem, world, steps = ridge_walk()
	lo, hi = maps.AR_BRIDGE
	assert_true(hi - lo + 1 == 9, "the bridge is not nine nodes long")
	y = maps.AR_SADDLE_Y
	assert_true(y - maps.SURFACE >= 5, "the bridge is not high over the water")
	mid = maps.AR_MID
	rows = {mid - 1: (maps.PACKED_ICE, maps.CRYSTAL_DIM), mid: (maps.ICE,),
		mid + 1: (maps.PACKED_ICE, maps.CRYSTAL_DIM)}
	for x in range(lo, hi + 1):
		for z, kinds in rows.items():
			assert_true(world.at(x, y, z) in kinds,
				f"the bridge at {(x, z)} is {world.at(x, y, z)!r}, not ice")
			assert_true((x, y + 1, z) in steps, f"the bridge at {(x, z)} cannot be walked")
			# Headroom above, and a drop beneath: the icicles hang under the edge
			# rows only, and no further than two nodes.
			for above in range(y + 1, y + 4):
				assert_true(world.at(x, above, z) in ("air", maps.CHASE),
					f"something stands over the bridge at {(x, above, z)}")
			hung = 0
			for below in range(y - 1, maps.SURFACE - 1, -1):
				if world.at(x, below, z) == "air":
					break
				hung += 1
				assert_true(world.at(x, below, z) == maps.ICE and z != mid,
					f"something other than an icicle hangs under the bridge at {(x, below, z)}")
			assert_true(hung <= 2, f"an icicle at {(x, z)} is {hung} nodes long")
			assert_true(all(world.at(x, below, z) == "air"
				for below in range(y - 3, maps.SURFACE)),
				f"the water under the bridge at {(x, z)} is not open")
	# Open on both sides, from the sea to well over the walkers' heads.
	for x in range(lo + 1, hi):
		for z in (mid - 3, mid - 2, mid + 2, mid + 3):
			for yy in range(maps.SURFACE, y + 3):
				assert_true(world.at(x, yy, z) in ("air", maps.WATER),
					f"the bridge is walled in at {(x, yy, z)}: {world.at(x, yy, z)!r}")
	# No rail anywhere on or beside it.
	for x in range(lo, hi + 1):
		for z in range(world.sz):
			assert_true(world.at(x, y + 1, z) not in (maps.FENCE, maps.COLUMN),
				f"a rail on the bridge at {(x, z)}")


def test_alpine_ridge_alcove_shelters_the_middle_of_the_route() -> None:
	"""A small room halfway: a roof, walls on three sides and a window of ice,
	open to the walk on the fourth, with a bench and a lantern that gutters,
	and it sits at the middle of the walk, not at an end."""
	schem, world, steps = ridge_walk()
	al = maps.AR_ALCOVE
	x0, x1, z0, z1 = al["x0"], al["x1"], al["z0"], al["z1"]
	floor = maps.AR_SADDLE_Y
	roof = floor + 4
	sx = schem.size[0]
	assert_true(abs((x0 + x1) / 2 - (sx - 1) / 2) <= 2, "the alcove is not midway along the walk")
	for x in range(x0, x1 + 1):
		for z in range(z0, z1 + 1):
			assert_true(world.at(x, roof, z) == maps.PLANKS, f"the alcove has no roof at {(x, z)}")
	for y in range(floor + 1, roof):
		for z in range(z0, z1 + 1):
			if z != z1 and y != floor + 2:
				assert_true(world.at(x0, y, z) == maps.BRICK, f"no west wall at {(x0, y, z)}")
			assert_true(world.at(x1, y, z) == maps.BRICK, f"no east wall at {(x1, y, z)}")
		for x in range(x0, x1 + 1):
			assert_true(world.at(x, y, z0) == maps.BRICK, f"no back wall at {(x, y, z0)}")
	assert_true(world.at(x0, floor + 2, z0 + 1) == maps.ICE, "the west wall has no window")
	# Open to the walk at the front, with a clear way in.
	for x in range(x0 + 1, x1):
		assert_true(world.at(x, floor + 1, z1) in ("air",) and world.at(x, floor + 2, z1) == "air",
			f"the alcove's mouth is closed at x {x}")
		assert_true((x, floor + 1, z1) in steps, f"the alcove's floor at x {x} is out of reach")
	middle = (x0 + x1) // 2
	assert_true(world.at(middle, floor + 2, z0 + 1) == maps.LANTERN, "no lantern over the bench")
	assert_true(world.at(middle, floor + 3, z0 + 1) == maps.FLICKER, "the lantern does not gutter")
	for x in range(x0 + 1, x1):
		if x != middle:
			assert_true(world.at(x, floor + 1, z0 + 1) == maps.PLANK_SLAB, f"no bench at x {x}")


def test_alpine_ridge_platforms_are_the_peaks() -> None:
	"""Both viewing platforms are whole decks of polished stone, railed on every
	side but the way on, and each is higher than anything the walk crosses
	before it: the second summit is the high point."""
	schem, world, steps = ridge_walk()
	tread = maps.AR_TREAD
	for p in maps.AR_PLATFORMS:
		x0, x1, z0, z1, deck = p["x0"], p["x1"], p["z0"], p["z1"], p["deck"]
		for x in range(x0, x1 + 1):
			for z in range(z0, z1 + 1):
				assert_true(world.at(x, deck, z) != "air", f"a hole in the deck at {(x, deck, z)}")
		for x in range(x0, x1 + 1):
			for z in (z0, z1):
				assert_true(world.at(x, deck + 1, z) in (maps.FENCE, maps.COLUMN),
					f"no rail along the platform at {(x, deck + 1, z)}")
		for z in range(z0, z1 + 1):
			if z not in maps.ar_walk_rows() or p is maps.AR_PLATFORM_B:
				assert_true(world.at(x0, deck + 1, z) in (maps.FENCE, maps.COLUMN),
					f"no rail across the platform's end at {(x0, deck + 1, z)}")
	a, b = maps.AR_PLATFORM_A, maps.AR_PLATFORM_B
	assert_true(b["deck"] > a["deck"] > maps.AR_SADDLE_Y,
		"the platforms are not the high points of the route")
	assert_true(max(tread.values()) == b["deck"], "the far summit is not the highest tread")
	assert_true(world.at(0, b["deck"] + 2, maps.AR_MID) == maps.wool("red"), "the far summit has no flag")
	assert_true(world.at(2, b["deck"] + 2, maps.AR_MID) == maps.FENCE, "the flag has no pole")


def test_alpine_ridge_lights_chase_the_route() -> None:
	"""Every chase controller sits over a lantern or a bridge crystal, the
	places count up the route in the order a visitor meets them and use every
	place in the loop, and the alcove's one light gutters instead."""
	schem, world, _ = ridge_walk()
	controllers = chase_controllers(schem)
	assert_true(len(controllers) >= 12, f"only {len(controllers)} chasing lights")
	route = sorted(controllers, key=lambda cell: (-cell[0], cell[2]))
	for index, cell in enumerate(route):
		x, y, z = cell
		below = world.at(x, y - 1, z)
		assert_true(below in (maps.LANTERN, maps.CRYSTAL_DIM),
			f"the chase controller at {cell} is over {below!r}, not a lamp")
		assert_true(controllers[cell] == index % 8,
			f"the chase at {cell} has place {controllers[cell]}, not {index % 8}")
	assert_true(set(controllers.values()) == set(range(8)), "the loop does not use every place")
	crystals = [c for c in route if world.at(c[0], c[1] - 1, c[2]) == maps.CRYSTAL_DIM]
	lo, hi = maps.AR_BRIDGE
	assert_true(len(crystals) >= 4 and all(lo <= c[0] <= hi for c in crystals),
		"the bridge's cold light is not on the bridge")
	flicker = schem.names.index(maps.FLICKER)
	assert_true(sum(1 for c in schem.content if c == flicker) == 1, "more than one guttering light")


def test_alpine_ridge_peaks_are_a_silhouette() -> None:
	"""Two pale ranges stand in the sea beyond the south flank, taller than the
	platforms, as nothing but backdrop: nobody can walk onto them, and nothing
	in them is a light, a door or a rail."""
	schem = maps.schematics()["map_alpine_ridge"]

	class NoPropsToStandOn(World):
		"""A rail or a lamp post is something to lean on, not a floor: the
		walker in `World` hops a fence, a player cannot."""

		def standable(self, x: int, y: int, z: int) -> bool:
			return (super().standable(x, y, z)
				and self.at(x, y - 1, z) not in (maps.FENCE, maps.COLUMN, maps.LANTERN))

	world = NoPropsToStandOn(schem)
	steps = world.walk_distances(maps.AR_SPAWN)
	tall = 0
	for z in (maps.AR_FAR_Z, maps.AR_NEAR_Z):
		tops = [max((y for y in range(world.sy) if world.at(x, y, z) != "air"
			and world.at(x, y, z) != maps.WATER), default=0) for x in range(world.sx)]
		assert_true(max(tops) > maps.AR_PLATFORM_B["deck"] + 1,
			f"the range at row {z} is lower than the far platform")
		tall += sum(1 for t in tops if t > maps.AR_PLATFORM_A["deck"])
		assert_true(len({t for t in tops}) >= 6, f"the range at row {z} is a flat wall")
	assert_true(tall >= 12, "the distant peaks are too few and low")
	assert_true(not any(cell[2] < 2 for cell in steps),
		"a visitor can walk out onto the distant peaks")
	for z in (maps.AR_FAR_Z, maps.AR_NEAR_Z):
		for x in range(world.sx):
			for y in range(world.sy):
				assert_true(world.at(x, y, z) not in (maps.LANTERN, maps.FENCE, maps.CHASE,
					maps.CRYSTAL_DIM), f"the backdrop has a prop at {(x, y, z)}")


def test_snow_goes_through_the_mountain() -> None:
	"""The shortcut has to come out on the *far* face, not double back."""
	z0, z1 = maps.SHORTCUT_Z
	assert_true(z1 - z0 > maps.SNOW_SIZE[2] * 0.7,
		"the through-mountain tunnel does not span the mountain")
	assert_true(z0 < maps.PEAK[1] < z1,
		"the tunnel does not pass under the peak, so it is not a shortcut")
	world = World(maps.schematics()["map_snow_mountain"])
	# Just outside each portal the sky has to be open, or the "mouth" is a
	# pocket inside the mountain rather than a way out of it.
	for z in (z0 - 2, z1 + 2):
		column = [world.solid(19, y, z)
			for y in range(maps.SHORTCUT_Y, maps.SNOW_SIZE[1])]
		assert_true(not any(column), f"the tunnel mouth beside z={z} is buried")


def test_watermelon_is_walk_in() -> None:
	world = World(maps.schematics()["map_fruit_garden"])
	cx, cy, cz = maps.MELON
	inside = world.reachable((cx, maps.FLOOR + 1, cz))
	room = {cell for cell in inside
		if abs(cell[0] - cx) <= 3 and abs(cell[2] - cz) <= 3}
	assert_true(len(room) >= 25,
		f"the watermelon interior is only {len(room)} cells; it has to be a room")
	# And it still has to look like a watermelon from outside: rind, stripes,
	# flesh and seeds all present on the same object.
	shell = collections.Counter(
		world.at(x, y, z)
		for x in range(cx - maps.MELON_RADIUS, cx + maps.MELON_RADIUS + 1)
		for y in range(maps.FLOOR, cy + maps.MELON_RADIUS + 1)
		for z in range(cz - maps.MELON_RADIUS, cz + maps.MELON_RADIUS + 1))
	for part in ("dark_green", "green", "red", "black"):
		assert_true(shell["lw_nodes:wool_" + part] > 0,
			f"the watermelon has no {part} nodes")


def test_lighthouse_tunnel_is_under_water() -> None:
	"""The tunnel is the lagoon's floor, not a corridor beside it.

	Under open water every wall and roof node is glass with water on its far
	side, and the pool on the jetty is water on the same glass the tunnel has
	for a roof — so from inside you look up into the pool, and from the jetty
	down through it into the tunnel.
	"""
	world = World(maps.schematics()["map_lighthouse_tide"])
	t = maps.TIDE_TUNNEL
	top = maps.TIDE_TOP
	submerged = 0
	for x in range(t["x0"], t["x1"] + 1):
		if world.at(x, top, t["z0"] - 2) != maps.WATER:
			continue
		submerged += 1
		for y in range(t["floor"] + 1, top + 1):
			for z in (t["z0"] - 1, t["z1"] + 1):
				assert_true(world.at(x, y, z) == maps.GLASS,
					f"tunnel wall ({x},{y},{z}) under the lagoon is {world.at(x, y, z)}")
		for z in range(t["z0"], t["z1"] + 1):
			assert_true(world.at(x, top, z) == maps.GLASS,
				f"tunnel roof ({x},{top},{z}) under the lagoon is {world.at(x, top, z)}")
			# Head height is below the lagoon's surface: this is under water.
			assert_true(t["floor"] + 2 < top + 1,
				"the tunnel's head room is above the waterline")
	assert_true(submerged >= 10,
		f"only {submerged} columns of the tunnel are under the lagoon")
	x0, x1, z0, z1 = maps.TIDE_POOLS[0]
	for x in range(x0, x1 + 1):
		for z in range(z0, z1 + 1):
			assert_true(world.at(x, maps.JETTY_DECK, z) == maps.WATER,
				f"the tide pool over the tunnel is dry at ({x}, {z})")
			assert_true(world.at(x, maps.JETTY_DECK - 1, z) == maps.GLASS,
				f"the tide pool over the tunnel has no glass floor at ({x}, {z})")
			assert_true(z0 < t["z0"] or z > t["z1"]
				or world.at(x, t["floor"] + 2, z) == maps.AIR,
				f"the pool's glass is not the tunnel's roof at ({x}, {z})")


def test_rainbow_arches_are_a_walk_under_open_sky() -> None:
	"""Seven bands the whole way, no step sooner than four, and sky above."""
	world = World(maps.schematics()["map_rainbow_storm"])
	bands = [maps.wool(color) for color in maps.RAINBOW_BANDS]
	heights = [maps.arch_height(x) for x in range(world.sx)]
	assert_true(heights[0] == maps.FLOOR and heights[-1] == maps.FLOOR,
		"the rainbow's landings are not level with the causeway")
	assert_true(max(heights) == maps.FLOOR + maps.ARCH_RISE,
		f"the arches crest at {max(heights)}, not FLOOR + {maps.ARCH_RISE}")
	last_step = None
	for x, h in enumerate(heights):
		for z, band in zip(range(maps.DECK_Z0, maps.DECK_Z1 + 1), bands):
			assert_true(world.at(x, h - 1, z) == band,
				f"rainbow deck at ({x}, {h - 1}, {z}) is {world.at(x, h - 1, z)!r}, "
				f"not {band}")
			for y in range(h, world.sy):
				assert_true(world.at(x, y, z) == "air",
					f"something stands on the rainbow deck at ({x}, {y}, {z}); "
					"the storm is the sky, not a ceiling")
		if x > 0 and h != heights[x - 1]:
			assert_true(abs(h - heights[x - 1]) == 1,
				f"the rainbow climbs {h - heights[x - 1]} at x {x}")
			assert_true(last_step is None or x - last_step >= maps.ARCH_RUN,
				f"the rainbow steps at x {last_step} and again at x {x}")
			last_step = x
	for x, z in maps.RAINBOW_RODS:
		crest = maps.arch_height(x)
		assert_true(heights[x] == crest == maps.FLOOR + maps.ARCH_RISE,
			f"the rod at x {x} is not on a crest")
		assert_true(world.solid(x, crest, z) and not world.solid(x, crest + 1, z)
			if crest + 1 < world.sy else world.solid(x, crest, z),
			f"the rod at ({x}, {crest}, {z}) is not one node proud of the crest")
		assert_true(not (maps.DECK_Z0 <= z <= maps.DECK_Z1),
			f"the rod at ({x}, {z}) stands on the deck")


def test_storm_rods_stand_under_open_sky() -> None:
	"""Every rod lw_maps aims a bolt at is a post with nothing over it."""
	harness = run_lua_harness()
	if harness is None:
		return
	built = maps.schematics()
	assert_true("halloween_storm" in harness["rods"],
		"the thunder chapel has no lightning rods in lw_maps")
	for map_id, rods in harness["rods"].items():
		world = World(built["map_" + map_id])
		for x, y, z in rods:
			assert_true(world.at(x, y, z) == maps.FENCE,
				f"{map_id}: the rod at {(x, y, z)} is {world.at(x, y, z)!r}, not a post")
			for above in range(y + 1, world.sy):
				assert_true(world.at(x, above, z) == "air",
					f"{map_id}: {world.at(x, above, z)} over the rod at {(x, y, z)}; "
					"the bolt would come down through it")
	assert_true(sorted(harness["rods"]["halloween_storm"])
		== sorted(maps.STORM_CHAPEL_RODS),
		"lw_maps' thunder chapel rods are not the generator's STORM_CHAPEL_RODS")


def test_lighthouse_stair_climbs_every_turn() -> None:
	"""The spiral goes all the way up: no turn is a jump, none is a ceiling."""
	world = World(maps.schematics()["map_lighthouse_tide"])
	seen = world.reachable(maps.LIGHTHOUSE_SPAWN)
	cx, cz = maps.TOWER
	inside = {cell for cell in seen
		if maps.tower_radius(cell[0], cell[2]) <= maps.TOWER_RADIUS - maps.TOWER_WALL}
	heights = {cell[1] for cell in inside}
	missing = [y for y in range(maps.FLOOR, maps.LANTERN_FLOOR + 1) if y not in heights]
	assert_true(not missing,
		f"the lighthouse stair has no standable tread at heights {missing}")


def test_bazaar_lanterns_chase_round_the_arcade() -> None:
	"""Every chase controller has a lantern under it, and the loop is whole.

	A controller over anything but a registered lamp does nothing, and a loop
	with a missing index has a dark gap that travels round it.
	"""
	schem = maps.schematics()["map_crystal_bazaar"]
	world = World(schem)
	chase = schem.names.index(maps.CHASE)
	indices = []
	for i, content in enumerate(schem.content):
		if content != chase:
			continue
		sx, sy = schem.size[0], schem.size[1]
		x, y, z = i % sx, (i // sx) % sy, i // (sx * sy)
		below = world.at(x, y - 1, z)
		assert_true(below in (maps.LANTERN, maps.LANTERN_OFF),
			f"the chase controller at {(x, y, z)} is over {below}, not a lantern")
		indices.append(schem.param2[i])
	period = 8
	assert_true(len(indices) >= period,
		f"only {len(indices)} lanterns chase; a loop needs at least {period}")
	assert_true(set(indices) == set(range(period)),
		f"the chase loop's places are {sorted(set(indices))}, not 0..{period - 1}")
	# Stall posts carry the lanterns; none stands in the aisle.
	aisle = range(maps.AISLE_Z[0], maps.AISLE_Z[1] + 1)
	for x, z in maps.build_stalls(maps.Build(*maps.BAZAAR_SIZE)):
		assert_true(z not in aisle, f"a stall post at ({x}, {z}) is in the aisle")


def test_bazaar_dome_is_walkable() -> None:
	"""No step up the dome is more than a node: it is walked, not climbed."""
	cx, cz = maps.ROTUNDA
	for x in range(cx - 8, cx + 9):
		for z in range(cz - 8, cz + 9):
			here = maps.dome_height(maps.rotunda_radius(x, z))
			for dx, dz in ((1, 0), (0, 1)):
				there = maps.dome_height(maps.rotunda_radius(x + dx, z + dz))
				assert_true(abs(here - there) <= 1,
					f"the dome steps {abs(here - there)} nodes between "
					f"({x}, {z}) and ({x + dx}, {z + dz})")


def check_shell(world, height, spawn, label: str) -> None:
	"""A basalt cone is hollow — the snow mountain already spent the filled-cone
	budget — and sealed, so nothing a visitor can reach looks into the hollow.

	A shell here means no rock more than two nodes from open space, and a
	hollow that open air cannot get into. `height(x, z)` is the generator's
	top of the cone's mass, and `spawn` where the walk starts.
	"""
	mass = {maps.BASALT, maps.STONE}
	cone = [(x, y, z) for x in range(world.sx) for z in range(world.sz)
		for y in range(maps.FLOOR, height(x, z) + 1)]

	# Open space: air (or anything else not rock) the sky can reach.
	outside = set()
	queue = collections.deque()
	for x in range(world.sx):
		for z in range(world.sz):
			cell = (x, world.sy - 1, z)
			outside.add(cell)
			queue.append(cell)
	while queue:
		x, y, z = queue.popleft()
		for dx, dy, dz in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)):
			n = (x + dx, y + dy, z + dz)
			if n in outside or not (0 <= n[0] < world.sx and maps.FLOOR <= n[1] < world.sy
					and 0 <= n[2] < world.sz):
				continue
			if world.at(*n) in mass:
				continue
			outside.add(n)
			queue.append(n)

	hollow = [cell for cell in cone if world.at(*cell) not in mass
		and cell not in outside]
	rock = [cell for cell in cone if world.at(*cell) in mass]
	assert_true(len(hollow) > len(rock) // 2,
		f"the {label}'s cone has {len(rock)} rock nodes and only {len(hollow)} "
		"hollow ones; it is supposed to be a shell")
	# Every rock node is within two of open space or of the hollow's edge: the
	# walls are two thick, not solid.
	near = {}
	queue = collections.deque()
	for cell in cone:
		if world.at(*cell) not in mass:
			near[cell] = 0
			queue.append(cell)
	for x in range(world.sx):
		for z in range(world.sz):
			cell = (x, height(x, z) + 1, z)
			near.setdefault(cell, 0)
			queue.append(cell)
	while queue:
		x, y, z = queue.popleft()
		if near[(x, y, z)] >= 2:
			continue
		for dx, dy, dz in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)):
			n = (x + dx, y + dy, z + dz)
			if n not in near:
				near[n] = near[(x, y, z)] + 1
				queue.append(n)
	deep = [cell for cell in rock if cell not in near]
	assert_true(not deep, f"{len(deep)} nodes of the {label}'s rock are more than "
		f"two from any face, e.g. {deep[:3]}; the cone is filled there")
	# Sealed: a visitor never stands in, or puts their head into, the hollow.
	for x, y, z in world.reachable(spawn):
		for cell in ((x, y, z), (x, y + 1, z)):
			assert_true(cell not in hollow,
				f"a visitor at {(x, y, z)} can see into the {label}'s hollow")


def test_caldera_is_a_shell() -> None:
	world = World(maps.schematics()["map_smoke_caldera"])
	check_shell(world, maps.caldera_height, maps.CALDERA_SPAWN, "caldera")


def test_crater_rim_is_a_shell() -> None:
	world = World(maps.schematics()["map_crater_rim"])
	check_shell(world, maps.rc_height, maps.RC_SPAWN, "crater rim")


def test_caldera_goes_through_and_round() -> None:
	"""Up and through, like the snow mountain: the tube comes out on the far
	face from the trailhead, and the rim can be walked all the way round."""
	world = World(maps.schematics()["map_smoke_caldera"])
	z_mid = (maps.TUBE_Z[0] + maps.TUBE_Z[1]) // 2
	assert_true(maps.TUBE_MOUTH_X < maps.VENT[0] < maps.CALDERA_SPAWN[0],
		"the tube does not come out on the far side from the trailhead")
	column = [world.solid(maps.TUBE_MOUTH_X - 1 + 1, y, z_mid)
		for y in range(maps.FLOOR, maps.FLOOR + 2)]
	assert_true(not any(column), "the tube's far mouth is blocked")
	seen = world.reachable(maps.CALDERA_SPAWN)
	bins = {int(maps.vent_angle(x, z) / (2 * math.pi) * 36)
		for (x, y, z) in seen if y == maps.RIM_TOP + 1
		and maps.RIM_INNER < maps.vent_radius(x, z) <= maps.RIM_OUTER + 0.5}
	missing = sorted(set(range(36)) - bins)
	assert_true(not missing,
		f"the rim walkway is broken at bearings {[b * 10 for b in missing]} degrees")
	# The lip is glass over open crater: look down from it and there is air.
	vx = int(maps.VENT[0])
	lip_z = int(maps.VENT[1] + maps.LIP_REACH + 1.5)
	assert_true(world.at(vx, maps.RIM_TOP, lip_z) == maps.GLASS,
		"the observation lip is not glass")
	assert_true(world.at(vx, maps.RIM_TOP - 1, lip_z) == maps.AIR,
		"the observation lip is not out over the crater")


def test_arena_truss_lights_race_round_it() -> None:
	for name, _, edge, truss_y in ARENAS:
		check_truss(name, edge, truss_y)


def check_truss(name: str, edge: int, truss_y: int) -> None:
	"""Truss lights in loop order, a whole number of chase periods, so the
	lit pair laps the arena with no seam — the way the emitters race."""
	schem = maps.schematics()[name]
	world = World(schem)
	sx, sy = schem.size[0], schem.size[1]
	chase = schem.names.index(maps.CHASE)
	controllers = {}
	for i, content in enumerate(schem.content):
		if content == chase:
			controllers[(i % sx, (i // sx) % sy, i // (sx * sy))] = schem.param2[i]
	ring = maps.truss_ring(edge)
	assert_true(len(ring) == 4 * edge and len(set(ring)) == 4 * edge,
		f"{name}: the truss is {len(ring)} cells round, not {4 * edge}")
	lights = [cell for index, cell in enumerate(ring)
		if index % maps.TRUSS_LIGHT_SPACING == 0]
	assert_true(len(lights) % 8 == 0,
		f"{len(lights)} truss lights do not divide into chase periods of 8")
	assert_true(len(controllers) == len(lights),
		f"{len(controllers)} chase controllers for {len(lights)} truss lights")
	for place, (x, z) in enumerate(lights):
		key = (x, truss_y + 1, z)
		assert_true(controllers.get(key) == place % 8,
			f"{name}: the truss light at {(x, z)} is place {controllers.get(key)} "
			f"in the chase, not {place % 8}")
		assert_true(world.at(x, truss_y, z) == maps.STAGE_LIGHT_OFF,
			f"{name}: the chase controller at {key} is over {world.at(x, truss_y, z)}")
	for x, z in ring:
		assert_true(world.solid(x, truss_y, z), f"{name}: the truss has a gap at {(x, z)}")


def test_arena_stage_hosts_the_band() -> None:
	"""The cabs are where lw_maps points the amps, and the band and crowd
	lw_dance builds from them have somewhere to stand.

	lw_dance.stage_from_amps puts the band one node behind the middle of the
	line between the sources, at the cabs' own height, and `settle`s the
	crowd onto the floor five and seven nodes in front of that.
	"""
	world = World(maps.schematics()["map_concert_arena"])
	harness = run_lua_harness()
	sources = harness["amps"]["concert_arena"] if harness else tuple(
		(x, maps.FLOOR + 2, z) for x, z in maps.CONCERT_CABS)
	if harness:
		assert_true(set(harness["amps"]) <= {"concert_arena", "cabaret"},
			f"maps other than the concert arena and the cabaret have a stage: {sorted(harness['amps'])}")
	left, right = sources
	schem = maps.schematics()["map_concert_arena"]
	for source in sources:
		x, y, z = source
		cab = world.at(x, y - 1, z)
		assert_true(cab == maps.AMP_CAB, f"no amp cab under the sound source {source}: {cab}")
		index = node_index(world.sx, world.sy, x, y - 1, z)
		assert_true(schem.param2[index] == maps.NORTH,
			f"the cab at {(x, y - 1, z)} does not face the floor")
		assert_true(not world.solid(*source), f"the sound source {source} is inside a node")
	assert_true(left[0] < right[0] and left[2] == right[2],
		"the left source is not on the audience's left of a stage facing south")
	assert_true(abs(right[0] - left[0]) >= 6,
		"the cabs are too close together for the stereo to survive")
	# Facing south, `forward` is -z, so the band is one node north of the line.
	band_z = left[2] + 1
	band_y = left[1] - 1
	mid = (left[0] + right[0]) // 2
	for dx in (-2, -1, 0, 1, 2):
		assert_true(world.standable(mid + dx, band_y, band_z),
			f"the band has nowhere to stand at {(mid + dx, band_y, band_z)}")
	for back in (5, 7):
		for dx in range(-5, 6):
			cell = (mid + dx, maps.FLOOR, band_z - back)
			assert_true(world.standable(*cell), f"the crowd has nowhere to stand at {cell}")


def test_cabaret_stage_hosts_the_band() -> None:
	"""The cabaret's cabs face the room, far enough apart for stereo, and the
	band and fans have somewhere to stand, the same way as at the arena, on a
	stage that faces east instead of south."""
	world = World(maps.schematics()["map_cabaret"])
	schem = maps.schematics()["map_cabaret"]
	harness = run_lua_harness()
	sources = harness["amps"]["cabaret"] if harness else tuple(
		(x, maps.FLOOR + 2, z) for x, z in maps.CABARET_CABS)
	left, right = sources
	for source in sources:
		x, y, z = source
		cab = world.at(x, y - 1, z)
		assert_true(cab == maps.AMP_CAB, f"no amp cab under the cabaret source {source}: {cab}")
		index = node_index(world.sx, world.sy, x, y - 1, z)
		assert_true(schem.param2[index] == maps.WEST,
			f"the cabaret cab at {(x, y - 1, z)} does not face the room")
		assert_true(not world.solid(*source), f"the sound source {source} is inside a node")
	# Facing the stage from the floor means looking west, so the audience's
	# left is south (smaller z).
	assert_true(left[0] == right[0] and left[2] < right[2],
		"the left source is not on the audience's left of a stage facing east")
	assert_true(abs(right[2] - left[2]) >= 6,
		"the cabaret's cabs are too close together for the stereo to survive")
	# Facing east, `forward` is +x, so the band is one node west of the line.
	band_x = left[0] - 1
	band_y = left[1] - 1
	mid = (left[2] + right[2]) // 2
	for dz in (-2, -1, 0, 1, 2):
		assert_true(world.standable(band_x, band_y, mid + dz),
			f"the band has nowhere to stand at {(band_x, band_y, mid + dz)}")
	for dz in range(-3, 4):
		cell = (band_x + 5, maps.FLOOR, mid + dz)
		assert_true(world.standable(*cell), f"the fans have nowhere to stand at {cell}")
	# The dance floor is clear all the way to the door.
	for x in range(band_x + 3, maps.CABARET_SPAWN[0] + 1):
		for z in range(maps.CLUB_DOOR_Z[0], maps.CLUB_DOOR_Z[1] + 1):
			assert_true(world.standable(x, maps.FLOOR, z),
				f"something blocks the aisle from the door at {(x, maps.FLOOR, z)}")


def test_arena_banners_are_whole_and_face_the_floor() -> None:
	check_banners("map_around_arena", {maps.AROUND_SIGN: 2, maps.LACE_BANNER: 7,
		maps.PORTRAIT_RUBELLA: 1, maps.PORTRAIT_LILLITH: 1})
	check_banners("map_concert_arena", {maps.AROUND_SIGN: 2, maps.LACE_BANNER: 11,
		maps.PORTRAIT_RUBELLA: 1, maps.PORTRAIT_LILLITH: 1})


def test_around_arena_has_no_cabs() -> None:
	"""The song lives only in the concert arena: no cab to punch it into life."""
	schem = maps.schematics()["map_around_arena"]
	assert_true(maps.AMP_CAB not in schem.names, "the Around arena still has amp cabs")
	text = (LW_MAPS / "init.lua").read_text(encoding="utf-8")
	start = text.index('id = "around_arena"')
	block = text[start:text.index("lw_maps.register(", start)]
	assert_true("amps" not in re.sub(r"--[^\n]*", "", block),
		"the Around arena's registration still has amps")


def check_banners(name: str, expected: dict) -> None:
	world = World(maps.schematics()[name])
	schem = maps.schematics()[name]
	# The cell in front of a banner's art, per facedir: the art looks the
	# opposite way to core.facedir_to_dir.
	front = {maps.NORTH: (0, -1), maps.EAST: (-1, 0), maps.WEST: (1, 0)}
	for (name, cols, rows), placed in expected.items():
		for index in range(1, cols * rows + 1):
			node = f"{name}_{index}"
			cells = [i for i, c in enumerate(schem.content) if schem.names[c] == node] \
				if node in schem.names else []
			assert_true(len(cells) == placed,
				f"{name}: {node} is placed {len(cells)} times, expected {placed}")
			for i in cells:
				x, y, z = i % world.sx, (i // world.sx) % world.sy, i // (world.sx * world.sy)
				dx, dz = front[schem.param2[i]]
				ahead = (x + dx, y, z + dz)
				assert_true(not world.solid(*ahead),
					f"{node} at {(x, y, z)} faces into {world.at(*ahead)}")


def test_arena_lasers_ride_the_truss() -> None:
	"""lw_maps' laser track is the generator's truss, and the emitters ride
	clear of anything on top of it."""
	harness = run_lua_harness()
	if harness is None:
		return
	for name, map_id, edge, truss_y in ARENAS:
		x0, z0, x1, z1, y = harness["tracks"][map_id]
		assert_true((x0, z0, x1, z1) == (0, 0, edge, edge),
			f"{map_id}: the laser track {(x0, z0, x1, z1)} is not the truss round the edge")
		assert_true(y == truss_y, f"{map_id}: the lasers ride at y {y}, the truss is at {truss_y}")
		world = World(maps.schematics()[name])
		for x, z in maps.truss_ring(edge):
			assert_true(not world.solid(x, y + 1, z),
				f"{map_id}: an emitter would ride through {world.at(x, y + 1, z)} "
				f"at {(x, y + 1, z)}")


def chase_controllers(schem) -> dict:
	sx, sy = schem.size[0], schem.size[1]
	chase = schem.names.index(maps.CHASE)
	return {(i % sx, (i // sx) % sy, i // (sx * sy)): schem.param2[i]
		for i, content in enumerate(schem.content) if content == chase}


def test_serpent_lights_run_up_the_coil() -> None:
	"""Every chase controller on the field is over a scale of the coil, and
	their places climb from the tail to the neck, so the light runs up it."""
	schem = maps.schematics()["map_laser_serpent"]
	world = World(schem)
	controllers = chase_controllers(schem)
	assert_true(len(controllers) >= 40,
		f"only {len(controllers)} chase controllers on the serpent's coil")
	coil = maps.coil_cells()
	order = {cell: index for index, cell in enumerate(coil)}
	lit = []
	for (x, y, z), place in controllers.items():
		below = world.at(x, y - 1, z)
		assert_true(below == maps.SERPENT_SCALE_OFF,
			f"the chase controller at {(x, y, z)} is over {below}, not a scale")
		assert_true((x, y - 1, z) in order,
			f"the chase controller at {(x, y, z)} is not on the coil")
		lit.append((order[(x, y - 1, z)], place))
	lit.sort()
	for step, (_, place) in enumerate(lit):
		assert_true(place == step % 8,
			f"coil light {step} is place {place} in the chase, not {step % 8}")


def test_serpent_emitters_ride_the_coil() -> None:
	"""lw_maps' `coil` pattern is the generator's helix, its emitters climb
	clear of the body, and the other two patterns have room as well."""
	harness = run_lua_harness()
	if harness is None:
		return
	got = harness["coil"]["laser_serpent"]
	want = (maps.COIL_CENTRE[0], maps.COIL_CENTRE[1], maps.COIL_RADIUS, maps.COIL_Y0,
		maps.COIL_RISE, maps.COIL_TURNS, maps.COIL_START)
	assert_true(all(abs(a - b) < 1e-5 for a, b in zip(got, want)),
		f"lw_maps' coil {got} is not the generator's {want}")
	world = World(maps.schematics()["map_laser_serpent"])
	for i in range(200):
		x, y, z = maps.coil_point(i / 199)
		cell = (int(round(x)), int(round(y + 1.3)), int(round(z)))
		assert_true(not world.solid(*cell),
			f"a coil emitter would climb through {world.at(*cell)} at {cell}")
	mx, my, mz = harness["mouth"]["laser_serpent"]
	assert_true((mx, my, mz) == maps.SERPENT_MOUTH,
		f"the fan comes out of {(mx, my, mz)}, the mouth is at {maps.SERPENT_MOUTH}")
	assert_true(not world.solid(mx, my, mz), "the serpent's mouth is shut")
	x0, x1, z, y = harness["walk"]["laser_serpent"]
	assert_true(maps.SERPENT_WALK_Z[0] <= z <= maps.SERPENT_WALK_Z[1] and y == maps.FLOOR
		and x0 > maps.SERPENT_WALK_X0 and x1 < maps.SERPENT_SIZE[0],
		f"the beams land at x {x0}..{x1}, z {z}, y {y}: not on the walk")
	for x in range(x0, x1 + 1):
		assert_true(world.solid(x, y - 1, z) and not world.solid(x, y, z),
			f"the walk has no floor for the beams at {(x, y, z)}")


def test_wof_lasers_have_room() -> None:
	"""The serpent's `sweep` emitters race over the pylon caps, and the mirror
	hall's under its vault: clear the whole way round."""
	harness = run_lua_harness()
	if harness is None:
		return
	x0, z0, x1, z1, y = harness["tracks"]["laser_serpent"]
	assert_true(y == maps.SERPENT_PYLON_TOP, "the serpent's track is not at the pylon caps")
	assert_true({(x0, z0), (x1, z0), (x0, z1), (x1, z1)} == set(maps.SERPENT_PYLONS),
		"the serpent's track does not run cap to cap")
	built = maps.schematics()
	for name, map_id in (("map_laser_serpent", "laser_serpent"), ("map_mirror_hall", "mirror_hall")):
		world = World(built[name])
		x0, z0, x1, z1, y = harness["tracks"][map_id]
		ring = [(x, z0) for x in range(x0, x1 + 1)] + [(x, z1) for x in range(x0, x1 + 1)]
		ring += [(x0, z) for z in range(z0, z1 + 1)] + [(x1, z) for z in range(z0, z1 + 1)]
		for x, z in ring:
			assert_true(not world.solid(x, y + 1, z),
				f"{map_id}: an emitter would ride through {world.at(x, y + 1, z)} at {(x, y + 1, z)}")


def test_mirror_gallery_crystals_chase_round_it() -> None:
	"""The parapet's crystals, each under a chase controller, in one lap."""
	schem = maps.schematics()["map_mirror_hall"]
	world = World(schem)
	controllers = chase_controllers(schem)
	assert_true(len(controllers) >= 12, f"only {len(controllers)} chasing crystals")
	for (x, y, z), place in controllers.items():
		assert_true(y == maps.BALCONY_Y + 2 and world.at(x, y - 1, z) == maps.CRYSTAL_DIM,
			f"the chase controller at {(x, y, z)} is not over a parapet crystal")
	assert_true(sorted(controllers.values()) ==
		sorted(i % 8 for i in range(len(controllers))), "the gallery's chase has gaps")


def test_christmas_tree_lights() -> None:
	"""The village tree's garland: every chase controller over a dark bauble
	on the tree, in one unbroken run of places; flicker over lit baubles in
	between; and the star on the tip."""
	schem = maps.schematics()["map_christmas"]
	world = World(schem)
	controllers = chase_controllers(schem)
	dark = {b + "_off" for b in maps.BAUBLES}
	assert_true(len(controllers) >= 30, f"only {len(controllers)} lights in the garland")
	for (x, y, z), place in controllers.items():
		assert_true(world.at(x, y - 1, z) in dark,
			f"the chase controller at {(x, y, z)} is over {world.at(x, y - 1, z)}")
	assert_true(sorted(controllers.values()) ==
		sorted(i % 8 for i in range(len(controllers))), "the garland's chase has gaps")
	flicker = schem.names.index(maps.FLICKER)
	sx, sy = schem.size[0], schem.size[1]
	twinkles = [(i % sx, (i // sx) % sy, i // (sx * sy))
		for i, c in enumerate(schem.content) if c == flicker]
	assert_true(len(twinkles) >= 10, "the tree has no twinkling baubles")
	for x, y, z in twinkles:
		assert_true(world.at(x, y - 1, z) in maps.BAUBLES,
			f"the flicker at {(x, y, z)} is over {world.at(x, y - 1, z)}")
	cx, cz = maps.XMAS_TREE
	assert_true(world.at(cx, maps.XMAS_TREE_TOP + 1, cz) == maps.STAR, "the tree has no star")


def test_wof_christmas_tree_burns() -> None:
	"""The burning tree: embers under flicker, a garland of scales chasing up
	it in one run, crystal baubles, presents round it, and a laser in the
	star."""
	schem = maps.schematics()["map_wof_christmas"]
	world = World(schem)
	controllers = chase_controllers(schem)
	garland = {k: v for k, v in controllers.items()
		if world.at(k[0], k[1] - 1, k[2]) == maps.SERPENT_SCALE_OFF}
	assert_true(len(garland) >= 12, f"only {len(garland)} lights in the neon garland")
	assert_true(sorted(garland.values()) == sorted(i % 8 for i in range(len(garland))),
		"the garland's chase has gaps")
	for (x, y, z), _ in controllers.items():
		assert_true(world.at(x, y - 1, z) in (maps.SERPENT_SCALE_OFF, maps.CRYSTAL_DIM,
			maps.LANTERN_OFF), f"the chase controller at {(x, y, z)} drives nothing")
	flicker = schem.names.index(maps.FLICKER)
	sx, sy = schem.size[0], schem.size[1]
	embers = [(i % sx, (i // sx) % sy, i // (sx * sy))
		for i, c in enumerate(schem.content) if c == flicker]
	assert_true(len(embers) >= 20, "the tree is barely alight")
	for x, y, z in embers:
		assert_true(world.at(x, y - 1, z) == maps.EMBER,
			f"the flicker at {(x, y, z)} is over {world.at(x, y - 1, z)}")
	cx, cz = maps.WOF_XMAS_TREE
	top = maps.WOF_XMAS_TREE_TOP
	assert_true(world.at(cx, top + 2, cz) == maps.LASER_BLOCK, "the star has no laser in it")
	presents = sum(1 for c in schem.content if schem.names[c] in maps.PRESENTS)
	assert_true(presents >= 20, f"only {presents} presents on the island")


def controller_cells(schem) -> list:
	"""Every chase and flicker controller on a map."""
	wanted = {schem.names.index(n) for n in (maps.CHASE, maps.FLICKER) if n in schem.names}
	sx, sy = schem.size[0], schem.size[1]
	return [(i % sx, (i // sx) % sy, i // (sx * sy))
		for i, c in enumerate(schem.content) if c in wanted]


def test_christmas_bell_tower_climbs_to_the_bell() -> None:
	"""The bell tower's stair: a plank stair on every step, one node up at a
	time with three clear above it, from the door to the belfry; and the bell
	is there, under the roof, with the tree in view over the rail."""
	world = World(maps.schematics()["map_christmas"])
	t = maps.XMAS_BELL_TOWER
	deck = maps.XMAS_BELFRY_DECK
	steps = deck - maps.SURFACE
	for k in range(1, steps + 1):
		x, z, _facing = maps.XMAS_BELL_STAIR[(k - 1) % len(maps.XMAS_BELL_STAIR)]
		y = maps.SURFACE + k
		assert_true(world.at(x, y, z) == maps.PLANK_STAIR,
			f"bell tower: step {k} at {(x, y, z)} is {world.at(x, y, z)}")
		for up in (1, 2, 3):
			assert_true(not world.solid(x, y + up, z),
				f"bell tower: no headroom over step {k}, at {(x, y + up, z)}")
	mx, mz = (t["x0"] + t["x1"]) // 2, (t["z0"] + t["z1"]) // 2
	assert_true(world.at(mx, maps.XMAS_BELL_ROOF - 1, mz) == maps.GOLD, "the tower has no bell")
	walk = world.walk_distances(maps.SPAWNS["map_christmas"])
	belfry = [cell for cell in walk if cell[1] == deck + 1
		and t["x0"] < cell[0] < t["x1"] and t["z0"] < cell[2] < t["z1"]]
	assert_true(len(belfry) >= 5, f"only {len(belfry)} places to stand in the belfry")
	# Nobody walks off the belfry: the rail is whole, and nothing in the
	# tower lets a walker out except the door.
	for x in range(t["x0"], t["x1"] + 1):
		for z in range(t["z0"], t["z1"] + 1):
			if x in (t["x0"], t["x1"]) or z in (t["z0"], t["z1"]):
				assert_true(world.solid(x, deck + 1, z),
					f"bell tower: a gap in the belfry rail at {(x, deck + 1, z)}")


def test_christmas_second_pass_keeps_the_ways_clear() -> None:
	"""The path in is still three wide with three nodes of headroom; the
	garlands hang clear of anyone under them; and the pass added no lamp
	controllers: every one on the island is still on the tree."""
	schem = maps.schematics()["map_christmas"]
	world = World(schem)
	z0, z1 = maps.XMAS_PATH_Z
	cx, cz = maps.XMAS_TREE
	for x in range(0, cx - int(maps.XMAS_TREE_RADIUS) - 2):
		for z in range(z0, z1 + 1):
			for y in range(maps.FLOOR, maps.FLOOR + 3):
				assert_true(not world.solid(x, y, z),
					f"christmas: {world.at(x, y, z)} in the path at {(x, y, z)}")
	lo, hi = maps.XMAS_GARLAND_POSTS
	swag = 0
	for index in range(1, hi - lo):
		for x, z in ((lo + index, lo), (lo + index, hi), (lo, lo + index), (hi, lo + index)):
			if world.at(x, maps.FLOOR, z) == maps.COLUMN:
				swag += 1                    # a lamp post the swag is tied to
				continue
			hung = [y for y in range(maps.FLOOR + 1, maps.FLOOR + 5) if world.solid(x, y, z)]
			assert_true(len(hung) == 1 and hung[0] >= maps.FLOOR + 2,
				f"christmas: the garland over {(x, z)} is at {hung}, not clear of a walker")
			assert_true(world.at(x, hung[0], z) in maps.BAUBLES + (maps.PINE_LEAVES,),
				f"christmas: the garland has {world.at(x, hung[0], z)} in it")
			swag += 1
	assert_true(swag == 4 * (hi - lo - 1), "a side of the garland square is short")
	for x, y, z in controller_cells(schem):
		assert_true(math.hypot(x - cx, z - cz) <= maps.XMAS_TREE_RADIUS + 1.5,
			f"christmas: a lamp controller off the tree, at {(x, y, z)}")


def test_christmas_cellar_is_a_room() -> None:
	"""The gingerbread cellar: under the house, two nodes of standing room,
	reached down the stairwell in the house's west aisle and by nothing else."""
	world = World(maps.schematics()["map_christmas"])
	c = maps.XMAS_CELLAR
	g = maps.XMAS_GINGERBREAD
	for x in range(c["x0"], c["x1"] + 1):
		for z in range(c["z0"], c["z1"] + 1):
			assert_true(world.solid(x, 0, z) and world.solid(x, maps.SURFACE, z),
				f"christmas: the cellar has no floor or no roof at {(x, z)}")
	stairs = [(g["x0"] + 1, 1, c["z0"] + 1), (g["x0"] + 1, 2, c["z0"] + 2)]
	for cell in stairs:
		assert_true(world.at(*cell) == maps.PLANK_STAIR,
			f"christmas: the cellar stair at {cell} is {world.at(*cell)}")
	open_roof = [(x, z) for x in range(g["x0"], c["x1"] + 2) for z in range(g["z0"], g["z1"] + 1)
		if not world.solid(x, maps.SURFACE, z)]
	assert_true(sorted(open_roof) == [(g["x0"] + 1, z) for z in range(c["z0"], c["z1"] + 1)],
		f"christmas: the cellar is open to the sky at {open_roof}")


def wof_xmas_second_pass_boxes() -> dict:
	"""The footprint of everything the second pass put on the island:
	name -> (x0, z0, x1, z1)."""
	def box(d, grow=0):
		return (d["x0"] - grow, d["z0"] - grow, d["x1"] + grow, d["z1"] + grow)
	b = maps.WOF_XMAS_BARRIER
	px, pz = maps.WOF_XMAS_CHAMPAGNE
	sx, sz = maps.WOF_XMAS_SNOWMAN
	hx, hz = maps.WOF_XMAS_CHIMNEY
	return {
		"chapel": box(maps.WOF_XMAS_CHAPEL, 1),
		"checkpoint": box(maps.WOF_XMAS_CHECKPOINT, 1),
		"barrier": (b["x0"], b["z"], b["x1"], b["z"]),
		"chorus line": (maps.WOF_XMAS_CHORUS["x0"], maps.WOF_XMAS_CHORUS["z0"],
			maps.WOF_XMAS_CHORUS["x1"] + 1, maps.WOF_XMAS_CHORUS["z1"]),
		"champagne tower": (px - 2, pz - 2, px + 3, pz + 2),
		"melting snowman": (sx - 2, sz - 2, sx + 2, sz + 2),
		"gift shop": box(maps.WOF_XMAS_GIFT_SHOP),
		"dressing room": (maps.WOF_XMAS_DRESSING["x0"] + 1, maps.WOF_XMAS_DRESSING["z0"],
			maps.WOF_XMAS_DRESSING["x1"], maps.WOF_XMAS_DRESSING["z1"] + 1),
		"chimney": (hx - 2, hz - 1, hx + 2, hz + 3),
	}


def test_wof_christmas_second_pass_stays_out_of_the_show() -> None:
	"""The flanks' set pieces keep clear of everything that moves: outside the
	plaza (so outside the lasers' coil and the embers' box), below the sweep
	track, off the dance floor where the beams land, and off the walk. They
	do not overlap each other, and they add no lamp controllers."""
	schem = maps.schematics()["map_wof_christmas"]
	world = World(schem)
	cx, cz = maps.WOF_XMAS_TREE
	d = maps.WOF_XMAS_DANCE
	w0, w1 = maps.WOF_XMAS_WALK_X
	boxes = wof_xmas_second_pass_boxes()
	claimed = {}
	for name, (x0, z0, x1, z1) in boxes.items():
		for x in range(x0, x1 + 1):
			for z in range(z0, z1 + 1):
				assert_true((x, z) not in claimed,
					f"wof_christmas: the {name} and the {claimed.get((x, z))} overlap at {(x, z)}")
				claimed[(x, z)] = name
				assert_true(math.hypot(x - cx, z - cz) > maps.WOF_XMAS_PLAZA_RADIUS,
					f"wof_christmas: the {name} is on the plaza at {(x, z)}")
				assert_true(not (d["x0"] <= x <= d["x1"] and d["z0"] <= z <= d["z1"]),
					f"wof_christmas: the {name} is on the dance floor at {(x, z)}")
				assert_true(not (w0 - 1 <= x <= w1 + 1 and z >= maps.WOF_XMAS_WALK_Z0),
					f"wof_christmas: the {name} is on the walk at {(x, z)}")
				for y in range(maps.WOF_XMAS_PYLON_TOP, schem.size[1]):
					assert_true(world.at(x, y, z) == "air" or name == "chapel",
						f"wof_christmas: the {name} reaches the sweep track's height at {(x, y, z)}")
	# The chapel's steeple is the one thing as tall as the track: it stands
	# well inside it.
	x0, z0, x1, z1 = boxes["chapel"]
	pylons_x = sorted({p[0] for p in maps.WOF_XMAS_PYLONS})
	for x in range(x0, x1 + 1):
		for z in range(z0, z1 + 1):
			for y in range(maps.WOF_XMAS_PYLON_TOP, schem.size[1]):
				if world.at(x, y, z) != "air":
					assert_true(pylons_x[0] + 3 <= x <= pylons_x[1] - 3,
						f"wof_christmas: the steeple is too near the sweep track at {(x, y, z)}")
	# The dance floor, where the beams land, is clear to head height.
	for x in range(d["x0"], d["x1"] + 1):
		for z in range(d["z0"], d["z1"] + 1):
			for y in range(maps.FLOOR, maps.FLOOR + 3):
				assert_true(not world.solid(x, y, z),
					f"wof_christmas: {world.at(x, y, z)} on the dance floor at {(x, y, z)}")
	# The walk in is still three wide with headroom.
	for x in range(w0, w1 + 1):
		for z in range(maps.WOF_XMAS_WALK_Z0, schem.size[2]):
			for y in range(maps.FLOOR, maps.FLOOR + 3):
				assert_true(not world.solid(x, y, z),
					f"wof_christmas: {world.at(x, y, z)} in the walk at {(x, y, z)}")
	for x, y, z in controller_cells(schem):
		assert_true((x, z) not in claimed,
			f"wof_christmas: a lamp controller in the {claimed.get((x, z))} at {(x, y, z)}")


def test_wof_christmas_dressing_room_has_two_doors() -> None:
	"""The dressing room is reached from the stage through the east wing, and
	from outside by the stage door: each way works with the other shut."""
	schem = maps.schematics()["map_wof_christmas"]
	r = maps.WOF_XMAS_DRESSING
	mz = (r["z0"] + r["z1"]) // 2
	inside = (r["x0"] + 2, maps.FLOOR + 1, mz)
	doors = {
		"the wing": (r["x0"], maps.FLOOR + 1, mz),
		"the stage door": (r["x1"] - 2, maps.FLOOR + 1, r["z1"]),
	}
	for name, door in doors.items():
		world = World(schem)
		assert_true(world.standable(*door), f"wof_christmas: {name} is not a doorway")
		shut = dict(doors)
		del shut[name]
		(sx_, sy_, sz_), = shut.values()
		blocked = set(node_index(schem.size[0], schem.size[1], sx_, sy_ + dy, sz_) for dy in (0, 1))
		solid = schem.names.index(maps.CURTAIN)

		class Shut(World):
			def at(self, x, y, z):
				if (0 <= x < self.sx and 0 <= y < self.sy and 0 <= z < self.sz
						and node_index(self.sx, self.sy, x, y, z) in blocked):
					return self.names[solid]
				return World.at(self, x, y, z)

		reach = Shut(schem).reachable(maps.SPAWNS["map_wof_christmas"])
		assert_true(inside in reach,
			f"wof_christmas: the dressing room cannot be reached by {name} alone")


def test_wof_christmas_lasers_spiral_the_tree() -> None:
	"""lw_maps' coil for the tree is the generator's, its emitters climb clear
	of the tree all the way up, the beams land on the dance floor, and the
	sweep track runs over the pylon caps with room to ride."""
	harness = run_lua_harness()
	if harness is None:
		return
	c = maps.WOF_XMAS_COIL
	got = harness["coil"]["wof_christmas"]
	want = (c["x"], c["z"], c["radius"], c["y0"], c["rise"], c["turns"], c["start"])
	assert_true(all(abs(a - b) < 1e-5 for a, b in zip(got, want)),
		f"lw_maps' tree coil {got} is not the generator's {want}")
	world = World(maps.schematics()["map_wof_christmas"])
	for i in range(300):
		s = i / 299
		angle = c["start"] + s * c["turns"] * 2 * math.pi
		cell = (int(round(c["x"] + c["radius"] * math.cos(angle))),
			int(round(c["y0"] + s * c["rise"] + 1.3)),
			int(round(c["z"] + c["radius"] * math.sin(angle))))
		assert_true(not world.solid(*cell),
			f"a tree emitter would climb through {world.at(*cell)} at {cell}")
	x0, x1, z, y = harness["walk"]["wof_christmas"]
	d = maps.WOF_XMAS_DANCE
	assert_true(d["x0"] <= x0 and x1 <= d["x1"] and d["z0"] <= z <= d["z1"] and y == maps.FLOOR,
		f"the beams land at x {x0}..{x1}, z {z}: not on the dance floor")
	for x in range(x0, x1 + 1):
		assert_true(world.solid(x, y - 1, z) and not world.solid(x, y, z),
			f"the dance floor has no floor for the beams at {(x, y, z)}")
	x0, z0, x1, z1, y = harness["tracks"]["wof_christmas"]
	assert_true(y == maps.WOF_XMAS_PYLON_TOP, "the sweep track is not at the pylon caps")
	assert_true({(x0, z0), (x1, z0), (x0, z1), (x1, z1)} == set(maps.WOF_XMAS_PYLONS),
		"the sweep track does not run cap to cap")
	ring = [(x, z0) for x in range(x0, x1 + 1)] + [(x, z1) for x in range(x0, x1 + 1)]
	ring += [(x0, z) for z in range(z0, z1 + 1)] + [(x1, z) for z in range(z0, z1 + 1)]
	for x, z in ring:
		assert_true(not world.solid(x, y + 1, z),
			f"an emitter would ride through {world.at(x, y + 1, z)} at {(x, y + 1, z)}")
	(ax, ay, az), (bx, by, bz) = [box for kind, box in harness["ambient"]["wof_christmas"]
		if kind == "embers"][0]
	cx, cz = maps.WOF_XMAS_TREE
	assert_true(ax <= cx <= bx and az <= cz <= bz and ay > maps.FLOOR,
		"the embers do not rise off the tree")


def test_cascade_falls_land_in_pools() -> None:
	"""Every fall is a sheet from the stream above down to a pool, and the
	streams it joins are water all the way to the lip."""
	world = World(maps.schematics()["map_waterfall_cascade"])
	x0, x1 = maps.CASCADE_RIVER_X
	for lower, upper in zip(maps.CASCADE_TIERS, maps.CASCADE_TIERS[1:]):
		z = lower["z0"]
		for x in range(x0, x1 + 1):
			for y in range(lower["top"] + 1, upper["top"] + 1):
				assert_true(world.at(x, y, z) == maps.WATERFALL,
					f"cascade: no falling water at {(x, y, z)}")
			assert_true(world.at(x, lower["top"], z) == maps.WATER,
				f"cascade: the fall at {(x, z)} does not land in a pool")
			assert_true(world.at(x, upper["top"], upper["z1"]) == maps.WATER,
				f"cascade: the stream above the fall at {(x, z)} is not water at the lip")
	s = maps.CASCADE_SPRING
	for x in range(s["x0"], s["x1"] + 1):
		assert_true(world.at(x, s["y1"], s["z"]) == maps.WATERFALL,
			"cascade: the spring has no sheet")
		assert_true(world.at(x, maps.CASCADE_TIERS[-1]["top"], s["z"]) == maps.WATER,
			"cascade: the spring does not land in the top pool")


def test_cascade_ambience_is_where_it_belongs() -> None:
	"""lw_maps' mist is at the foot of a fall, its petals under flowers, and
	its eruption out of the crater, under open sky."""
	harness = run_lua_harness()
	if harness is None:
		return
	world = World(maps.schematics()["map_waterfall_cascade"])
	mist = [box for kind, box in harness["ambient"]["waterfall_cascade"] if kind == "mist"]
	assert_true(len(mist) == len(maps.CASCADE_TIERS), "cascade: one mist per fall and the spring")
	for (ax, ay, az), (bx, by, bz) in mist:
		cells = [(x, y, z) for x in range(ax, bx + 1) for y in range(ay - 1, by + 1)
			for z in range(az, bz + 1)]
		assert_true(any(world.at(*c) == maps.WATERFALL for c in cells),
			f"cascade: the mist at {(ax, ay, az)} is not at a fall")
		assert_true(any(world.at(x, ay - 1, z) == maps.WATER
			for x in range(ax, bx + 1) for z in range(az, bz + 1)),
			f"cascade: the mist at {(ax, ay, az)} is not over a pool")
	for (ax, ay, az), (bx, by, bz) in harness["showers"]["waterfall_cascade"]:
		flowers = [(x, y, z) for x in range(ax, bx + 1) for y in range(ay, by + 2)
			for z in range(az, bz + 1) if world.at(x, y, z) == maps.MORNING_GLORY]
		assert_true(len(flowers) >= 3,
			f"cascade: the petal shower at {(ax, ay, az)} has no morning glories over it")
	x, y, z = harness["eruption"]["waterfall_cascade"]
	assert_true((x, y, z) == maps.CASCADE_CRATER,
		"lw_maps' eruption is not the generator's CASCADE_CRATER")
	assert_true(world.at(x, y - 1, z) == maps.LAVA,
		f"cascade: the eruption at {(x, y, z)} is not over the crater's lava")
	for above in range(y, world.sy):
		assert_true(world.at(x, above, z) in ("air", maps.FLICKER),
			f"cascade: {world.at(x, above, z)} over the crater")


def test_cascade_racks_and_geodes_are_on_the_way() -> None:
	"""Every bike rack and every geode can be reached from the path."""
	world = World(maps.schematics()["map_waterfall_cascade"])
	reach = world.reachable(maps.CASCADE_SPAWN)
	racks = [(x, y, z) for x in range(world.sx) for y in range(world.sy)
		for z in range(world.sz) if world.at(x, y, z) == maps.BIKE_RACK]
	assert_true(len(racks) == len(maps.CASCADE_RACKS), "cascade: a rack is missing")
	for x, y, z in racks:
		assert_true(world.solid(x, y - 1, z), f"cascade: the rack at {(x, y, z)} floats")
		assert_true(any((x + dx, y, z + dz) in reach
			for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1))),
			f"cascade: nobody can walk up to the rack at {(x, y, z)}")
	geodes = [(x, y, z) for x in range(world.sx) for y in range(world.sy)
		for z in range(world.sz) if world.at(x, y, z).startswith("lw_cascade:geode_")]
	colors = {world.at(*g) for g in geodes}
	assert_true(len(geodes) >= 9 and colors == set(maps.GEODES),
		f"cascade: {len(geodes)} geodes in {sorted(colors)}; want nine or more of all three")
	for x, y, z in geodes:
		# Within reach: someone stands beside it with it at their feet or head.
		near = any((x + dx, y - dy, z + dz) in reach
			for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)) for dy in (0, 1, 2))
		assert_true(near, f"cascade: the geode at {(x, y, z)} is out of reach of the path")


def test_committed_files_match_the_generator() -> None:
	"""A regenerated tree must be an empty diff, like every other asset here."""
	built = maps.schematics()
	for name, schem in built.items():
		path = SCHEM_DIR / f"{name}.mts"
		assert_true(path.exists(),
			f"{path} is missing; run util/content/generate_luanti_web_maps.py")
		assert_true(path.read_bytes() == write_mts(schem),
			f"{path.name} is stale; run util/content/generate_luanti_web_maps.py")
		again = read_mts(path.read_bytes())
		assert_true(again.size == schem.size, f"{name} roundtrip changed size")
		assert_true(again.content == schem.content, f"{name} roundtrip changed content")
		assert_true(again.param2 == schem.param2, f"{name} roundtrip changed param2")


def test_every_node_is_registered() -> None:
	"""No map may name a node nothing defines: that is a hole in the world.

	The registered names come from actually loading the mods under the Lua
	harness, because half of them are built by concatenation
	(``register_stair_and_slab``, the wool loop, the screen cells) and reading
	them out of the source would miss exactly those.
	"""
	harness = run_lua_harness()
	if harness is None:
		print("  (no Lua interpreter; skipped the node-registration check)")
		return
	registered = harness["nodes"]
	for name, schem in maps.schematics().items():
		for node in schem.names:
			if node == "air":
				continue
			assert_true(node in registered,
				f"{name} places {node}, which no mod in {GAME.name} registers")


# Singlenode demos that stay their own games. See maps.md, "Not in this pack".
OTHER_GAMES = ("rollercoaster", "log_ride", "spire_tunnel", "flower_island")
# Ride-system nodes. A decorative name that merely contains "cart" is fine;
# these are the track, flume, and boat pieces those games are built from.
RIDE_NODES = (
	"track_straight", "track_curve", "track_ramp", "track_support",
	"track_ornament", "flume_floor", "flume_wall", "flume_straight",
	"flume_curve", "flume_ramp", "channel_water", "log_boat",
)


def test_other_games_stay_out_of_the_pack() -> None:
	"""Park rides and the other singlenode demos stay out of the plaza pack."""
	def refuse(label: str, node: str) -> None:
		for game in OTHER_GAMES:
			assert_true(not node.startswith(game + ":"),
				f"{label} places {node}")
		for ride in RIDE_NODES:
			assert_true(ride not in node, f"{label} places ride node {node}")

	for path in SCHEM_DIR.glob("*.mts"):
		for game in OTHER_GAMES:
			assert_true(game not in path.name,
				f"{path.name} belongs to {game}; that game stays out of lw_world")
		for node in read_mts(path.read_bytes()).names:
			refuse(path.name, node)
	for name, schem in maps.schematics().items():
		for game in OTHER_GAMES:
			assert_true(game not in name,
				f"{name} is generated as a plaza map")
		for node in schem.names:
			refuse(name, node)
	for spec in maps.SPECS:
		for game in OTHER_GAMES:
			assert_true(game not in spec.name and game not in spec.id,
				f"{spec.name} is registered as a plaza map")
	registered = set(re.findall(r'register\(\s*"([^"]+)"',
		(LW_MAPS / "init.lua").read_text(encoding="utf-8")))
	for ride in RIDE_NODES:
		assert_true(ride not in registered, f"lw_maps registers {ride}")
	for game in OTHER_GAMES:
		assert_true(game not in registered,
			f"lw_maps registers a node from {game}")


def test_param2_survives() -> None:
	"""Seats are the reason schematic_from_cells learned about param2."""
	for name, schem in maps.schematics().items():
		if "lw_theater:seat" not in schem.names:
			continue
		seat = schem.names.index("lw_theater:seat")
		facings = {schem.param2[i]
			for i, content in enumerate(schem.content) if content == seat}
		assert_true(facings and facings != {0},
			f"{name} saved its seats at facedir 0; they would face the wrong way")


# What the pack may cost the Lua heap for the session, measured by running
# lw_world's loader under Lua 5.1 (measure_luanti_web_maps_heap.lua), and the
# high-water mark while the largest map loads. See wasm_porting.md.
#
# lw_world keeps each schematic run-length encoded in two strings, so a map
# costs what its runs cost, not what its box does: the thirteen maps keep about
# 127 KiB between them (the busiest, the thunder chapel and halloween lane, 17
# KiB), where the one-slot-per-cell arrays this replaced kept 10.0 MiB. These
# caps are set at a few times the measurement, so they still fail on a map
# that is not the sort of thing the encoding is good at (noise, a checkerboard
# fill) rather than being loosened to the old 10.5 MiB.
#
# The load peak is the engine's: core.read_schematic builds one small table per
# cell (about 250 bytes) before the loader packs it, and that exists in full
# for a moment whatever the loader keeps. It is the real ceiling on one map's
# size (the snow mountain's 44,800 cells peak at 10.9 MiB).
HEAP_BUDGET_KIB = 512
MAP_HEAP_BUDGET_KIB = 64
LOAD_PEAK_BUDGET_KIB = 16 * 1024


_HEAP: list = []


def measure_heap():
	# The Lua run is the slow part of this test, and two tests read it.
	if _HEAP:
		return _HEAP[0]
	_HEAP.append(_measure_heap())
	return _HEAP[0]


def _measure_heap():
	"""Returns ({map: (volume, kept KiB, peak KiB)}, kept, peak, stamp ms), or None.

	``stamp ms`` is, per map, what writing the whole map through lw_world's
	chunk stamper costs on this machine (see time_stamp in the Lua script).

	The Lua script also round-trips every cell through the loader's encoding
	and exits non-zero (failing this test) on any mismatch."""
	import tempfile
	with tempfile.TemporaryDirectory() as tmp:
		dumps = []
		for name, schem in maps.schematics().items():
			path = pathlib.Path(tmp) / f"{name}.dump"
			with path.open("w", encoding="utf-8") as out:
				out.write("%d %d %d\n" % schem.size)
				out.write(" ".join(schem.names) + "\n")
				out.write("\n".join(f"{c} {p}" for c, p in
					zip(schem.content, schem.param2)) + "\n")
			dumps.append(str(path))
		script = SCRIPT_DIR / "measure_luanti_web_maps_heap.lua"
		for binary in ("lua5.1", "lua", "luajit"):
			try:
				result = subprocess.run([binary, str(script), *dumps], cwd=str(ROOT),
					check=False, capture_output=True, text=True)
			except FileNotFoundError:
				continue
			if result.returncode != 0:
				raise SystemExit(result.stdout + result.stderr)
			per_map, stamp_ms, kept, peak = {}, {}, None, None
			for line in result.stdout.splitlines():
				fields = line.split()
				if fields[0] == "MAP":
					per_map[fields[1]] = (int(fields[2]), float(fields[3]), float(fields[4]))
				elif fields[0] == "STAMP":
					stamp_ms[fields[1]] = float(fields[2])
				elif fields[0] == "TOTAL":
					kept, peak = float(fields[1]), float(fields[2])
			return per_map, kept, peak, stamp_ms
	return None


def test_budget() -> None:
	"""The pack is content, and content is charged against the luanti_web package."""
	total = sum(path.stat().st_size for path in SCHEM_DIR.glob("map_*.mts"))
	assert_true(total < 64 * 1024,
		f"the map schematics are {total / 1024:.1f} KiB; budget is 64 KiB")
	textures = sorted((LW_MAPS / "textures").glob("*.png"))
	# Fifteen before the waterfall cascade, whose falls, glowing plants,
	# morning glories and particles (petals, flowers, mist) added seven.
	assert_true(len(textures) == 22,
		f"lw_maps ships {len(textures)} textures, expected 22")
	art = sum(path.stat().st_size for path in textures)
	assert_true(art < 16 * 1024,
		f"lw_maps textures are {art / 1024:.1f} KiB; budget is 16 KiB")

	nodes = maps.pack_volume()
	print(f"  pack: {len(maps.SPECS)} maps, {nodes} cells of {maps.NODE_BUDGET}, "
		f"{total / 1024:.1f} KiB on disk")
	# Volume no longer sets the heap (the measurement below does); it is the
	# creep guard on how much world the pack asks the server to generate and mesh.
	assert_true(nodes <= maps.NODE_BUDGET,
		f"the maps are {nodes} cells; the documented budget is {maps.NODE_BUDGET}")
	# One map's load peak scales with its box; past this it would approach the
	# load-peak budget below even before the other maps' strings are counted.
	big = [spec.name for spec in maps.SPECS if spec.volume > maps.MAX_MAP_VOLUME]
	assert_true(not big,
		f"{big} are over {maps.MAX_MAP_VOLUME} cells; split the map or raise "
		"MAX_MAP_VOLUME with a new load-peak measurement")

	heap = measure_heap()
	if heap is None:
		print("  (no Lua interpreter; skipped the heap measurement)")
		return
	per_map, kept, peak, _stamp_ms = heap
	for name, (volume, map_kept, map_peak) in per_map.items():
		print(f"  {name}: {volume} cells, keeps {map_kept:.1f} KiB, "
			f"peaks at {map_peak / 1024:.1f} MiB while loading")
		assert_true(map_kept <= MAP_HEAP_BUDGET_KIB,
			f"{name} keeps {map_kept:.1f} KiB of Lua heap; one map may keep "
			f"{MAP_HEAP_BUDGET_KIB} KiB (see wasm_porting.md)")
	print(f"  heap: keeps {kept:.1f} KiB of {HEAP_BUDGET_KIB}, "
		f"load peak {peak / 1024:.1f} MiB of {LOAD_PEAK_BUDGET_KIB / 1024:.0f}")
	assert_true(kept <= HEAP_BUDGET_KIB,
		f"the loaded maps keep {kept:.1f} KiB of Lua heap; the budget is "
		f"{HEAP_BUDGET_KIB} KiB (see wasm_porting.md)")
	assert_true(peak <= LOAD_PEAK_BUDGET_KIB,
		f"loading one map peaks at {peak / 1024:.1f} MiB of Lua heap; the budget is "
		f"{LOAD_PEAK_BUDGET_KIB / 1024:.0f} MiB (see wasm_porting.md)")


BASE_Y = 5

# --------------------------------------------------------------------------
# What loading a map costs one server step
# --------------------------------------------------------------------------
#
# Maps reach the world through mapgen: lw_world's mapgen script stamps
# whatever part of a map falls inside the chunk being generated, in one call,
# so the Lua work in one call is that part's cells. (Not through
# core.place_schematic: the one place that puts a whole map down at once is
# `/lw_schem place`, which on the web build goes through the engine's sliced
# place instead, a few mapblocks per server step.) A mapchunk is 80 nodes a
# side and the singlenode mapgen's chunks start at -32.
CHUNK_SIZE = 80
CHUNK_ORIGIN = -32

# The longest a server step may take on the web build, and the most nodes one
# on_generated call may stamp. The call is in the mapgen environment, on the
# emerge thread, so it delays the chunk rather than the server step. The measured cost of lw_world's stamper is
# about 0.08 microseconds a cell on Lua 5.1 (the whole snowy mountain, the
# heaviest chunk, takes some 3 ms here); the wasm build runs Lua two to four
# times slower, so 48,000 cells is at most some 15 ms of one call and leaves
# the rest of a 50 ms step to everything else. The cap is not a promise about
# milliseconds. It keeps a map from putting more Lua into one call than the
# heaviest map does now (44,800 cells in one chunk). The Lua is not where a
# chunk's time goes: the engine's per-chunk work (a voxel manipulator over
# the whole chunk, copied to Lua, lit and copied back) is, and no map can slice
# that. The measurements are in wasm_porting.md ("Server step budget").
SERVER_STEP_BUDGET_MS = 50
STAMP_CELLS_PER_CALL_BUDGET = 48_000


def map_origins() -> dict[str, tuple[int, int]]:
	"""Each map's (x, z) origin, as lw_maps registers it."""
	source = (LW_MAPS / "init.lua").read_text(encoding="utf-8")
	origins = {}
	for spec in maps.SPECS:
		block = source.split(f'id = "{spec.id}"', 1)[1].split("\n})", 1)[0]
		found = re.search(r"origin = \{x = (-?\d+), y = BASE, z = (-?\d+)\}", block)
		assert_true(found is not None, f"lw_maps' {spec.id} has no origin")
		origins[spec.id] = (int(found.group(1)), int(found.group(2)))
	return origins


def chunk_cells(spec, origin) -> dict:
	"""The cells of `spec` that fall in each mapchunk, by chunk index."""
	def span(low: int, size: int) -> range:
		first = (low - CHUNK_ORIGIN) // CHUNK_SIZE
		last = (low + size - 1 - CHUNK_ORIGIN) // CHUNK_SIZE
		return range(first, last + 1)

	def overlap(low: int, size: int, chunk: int) -> int:
		start = CHUNK_ORIGIN + chunk * CHUNK_SIZE
		return min(low + size, start + CHUNK_SIZE) - max(low, start)

	sx, sy, sz = spec.size
	ox, oz = origin
	return {(cx, cy, cz): overlap(ox, sx, cx) * overlap(BASE_Y, sy, cy)
			* overlap(oz, sz, cz)
		for cx in span(ox, sx) for cy in span(BASE_Y, sy) for cz in span(oz, sz)}


def test_stamp_work_per_call() -> None:
	"""No on_generated call stamps more cells than the budget (see above)."""
	origins = map_origins()
	worst_name, worst_cells = "", 0
	for spec in maps.SPECS:
		cells = chunk_cells(spec, origins[spec.id])
		assert_true(sum(cells.values()) == spec.volume,
			f"{spec.id}: its chunks hold {sum(cells.values())} cells, not {spec.volume}")
		heaviest = max(cells.values())
		if heaviest > worst_cells:
			worst_name, worst_cells = spec.id, heaviest
		assert_true(heaviest <= STAMP_CELLS_PER_CALL_BUDGET,
			f"{spec.id} puts {heaviest} cells into one mapchunk, so one on_generated "
			f"call stamps that many; the budget is {STAMP_CELLS_PER_CALL_BUDGET} (set "
			f"so that the stamp stays well inside {SERVER_STEP_BUDGET_MS} ms). Move the map, split it across chunks, "
			"or raise the budget on purpose with a new measurement in wasm_porting.md")
	line = (f"  heaviest on_generated stamp: {worst_name}, {worst_cells} cells of "
		f"{STAMP_CELLS_PER_CALL_BUDGET}")
	heap = measure_heap()
	if heap is not None and worst_name:
		whole = heap[3].get(f"map_{worst_name}")
		if whole:
			line += f" (whole map {whole:.1f} ms of Lua here)"
	print(line)


def test_sliced_place_matches_the_loader() -> None:
	"""The engine's sliced place and lw_world's loader read a map alike.

	`/lw_schem place` on the web build hands the committed file to the engine
	(core.place_schematic_sliced) instead of stamping it from the loader. The
	loader treats every probability but "never" as "always", and the engine
	does what the file says, so the two only agree while every cell is either
	always or never, and every Y slice is always."""
	for path in sorted(SCHEM_DIR.glob("*.mts")):
		schem = read_mts(path.read_bytes())
		odd = sorted({p for p in schem.param1 if p not in (0, 127)})
		assert_true(not odd,
			f"{path.name} has placement probabilities {odd}; the sliced place would "
			"roll them where lw_world's loader always places")
		assert_true(set(schem.slice_probs) <= {127},
			f"{path.name} has Y-slice probabilities {sorted(set(schem.slice_probs))}; "
			"the sliced place would drop slices the loader keeps")


def test_registry_agrees_with_the_schematics() -> None:
	"""lw_maps' footprints and spawns are the generator's, restated in Lua.

	The two halves cannot import each other, so this is what stops them
	drifting: move a spawn in Python and forget the registry, and a visitor
	arrives in the moat with the map behind them.
	"""
	source = (LW_MAPS / "init.lua").read_text(encoding="utf-8")
	assert_true(f"lw_maps.base_y = {BASE_Y}" in source,
		f"lw_maps.base_y is not {BASE_Y}, so local y {maps.SURFACE} is no "
		"longer the world's GROUND")
	for spec in maps.SPECS:
		name, key = spec.name, spec.id
		sx, sy, sz = spec.size
		block = source.split(f'id = "{key}"', 1)
		assert_true(len(block) == 2, f"lw_maps does not register {key}")
		block = block[1].split("\n})", 1)[0]
		assert_true('schem = ' not in block or f'schem = "{name}"' in block,
			f"lw_maps' {key} does not point at {name}")
		assert_true("size = {x = %d, y = %d, z = %d}" % (sx, sy, sz) in block,
			f"lw_maps has no {sx}x{sy}x{sz} footprint for {key}")
		origin = re.search(r"origin = \{x = (-?\d+), y = BASE, z = (-?\d+)\}", block)
		spawn = re.search(r"spawn = \{x = (-?\d+), y = BASE \+ (\d+), z = (-?\d+)\}",
			block)
		assert_true(origin is not None and spawn is not None,
			f"lw_maps' {key} has no origin/spawn in the expected shape")
		local = spec.spawn
		want = (int(origin.group(1)) + local[0], BASE_Y + local[1],
			int(origin.group(2)) + local[2])
		got = (int(spawn.group(1)), BASE_Y + int(spawn.group(2)),
			int(spawn.group(3)))
		assert_true(want == got,
			f"lw_maps sends visitors to {got} on {key}, but the schematic's "
			f"spawn {local} at that origin is {want}")
	harness = run_lua_harness()
	if harness is not None:
		registered = harness["maps"]
		built = [spec.id for spec in maps.SPECS]
		assert_true(registered == built,
			f"lw_maps registers {registered} but the generator builds {built}; "
			"keep them in the same order so /maps lists them as the docs do")


def test_entities_have_room() -> None:
	"""A moving prop sits in air, on something: the vane on its mast."""
	harness = run_lua_harness()
	if harness is None:
		return
	built = maps.schematics()
	for map_id, entity, (x, y, z) in harness["entities"]:
		world = World(built["map_" + map_id])
		assert_true(0 <= x < world.sx and 0 <= y < world.sy and 0 <= z < world.sz,
			f"{map_id}: {entity} at {(x, y, z)} is outside the map")
		assert_true(not world.solid(x, y, z),
			f"{map_id}: {entity} at {(x, y, z)} is inside {world.at(x, y, z)}")
		assert_true(world.solid(x, y - 1, z),
			f"{map_id}: {entity} at {(x, y, z)} floats; the schematic has nothing "
			"under it")


_HARNESS: list = []


def run_lua_harness():
	"""Run the headless lw_maps harness once; return what it reported.

	A dict with the ``nodes`` it registered, the map ids in registry order
	(``maps``) and the moving props (``entities``). Returns None when no Lua
	interpreter is installed, which is how the checks that depend on it degrade
	instead of failing on a bare container.
	"""
	if _HARNESS:
		return _HARNESS[0]
	script = SCRIPT_DIR / "test_luanti_web_maps.lua"
	for binary in ("lua5.1", "lua", "luajit"):
		try:
			result = subprocess.run([binary, str(script)], cwd=str(ROOT),
				check=False, capture_output=True, text=True)
		except FileNotFoundError:
			continue
		if result.returncode != 0:
			raise SystemExit(result.stdout + result.stderr)
		report = {"nodes": set(), "maps": [], "entities": [], "amps": {}, "tracks": {},
			"rods": {}, "coil": {}, "mouth": {}, "walk": {}, "ambient": {}, "showers": {},
			"eruption": {}}
		for line in result.stdout.splitlines():
			fields = line.split()
			if not fields:
				continue
			if fields[0] == "NODE":
				report["nodes"].add(fields[1])
			elif fields[0] == "MAP":
				report["maps"].append(fields[1])
			elif fields[0] == "AMPS":
				values = [int(v) for v in fields[2:8]]
				report["amps"][fields[1]] = (tuple(values[:3]), tuple(values[3:]))
			elif fields[0] == "ROD":
				report["rods"].setdefault(fields[1], []).append(
					tuple(int(v) for v in fields[2:5]))
			elif fields[0] == "COIL":
				report["coil"][fields[1]] = tuple(float(v) for v in fields[2:9])
			elif fields[0] == "MOUTH":
				report["mouth"][fields[1]] = tuple(int(v) for v in fields[2:5])
			elif fields[0] == "WALK":
				report["walk"][fields[1]] = tuple(int(v) for v in fields[2:6])
			elif fields[0] == "TRACK":
				report["tracks"][fields[1]] = tuple(int(v) for v in fields[2:7])
			elif fields[0] == "AMBIENT":
				values = [int(v) for v in fields[3:9]]
				report["ambient"].setdefault(fields[1], []).append(
					(fields[2], (tuple(values[:3]), tuple(values[3:]))))
			elif fields[0] == "SHOWER":
				values = [int(v) for v in fields[2:8]]
				report["showers"].setdefault(fields[1], []).append(
					(tuple(values[:3]), tuple(values[3:])))
			elif fields[0] == "ERUPT":
				report["eruption"][fields[1]] = tuple(int(v) for v in fields[2:5])
			elif fields[0] == "ENTITY":
				report["entities"].append((fields[1], fields[2],
					tuple(int(v) for v in fields[3:6])))
		assert_true(bool(report["nodes"]), "the Lua harness registered no nodes at all")
		_HARNESS.append(report)
		return report
	_HARNESS.append(None)
	return None


def test_lua_logic() -> None:
	"""The headless lw_maps harness: registry, atmosphere, lamps, /maps, atlas."""
	if run_lua_harness() is None:
		print("  (no Lua interpreter; skipped test_luanti_web_maps.lua)")


def main() -> int:
	for name, test in sorted(globals().items()):
		if name.startswith("test_") and callable(test):
			test()
			print("ok", name)
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
