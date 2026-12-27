#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Checks for lw_expedition (no engine required).

Runs test_luanti_web_expedition.lua, then checks every objective target and
every fast-travel point it reports against the committed map schematics: the
node to interact with is there and in reach, the places to stand are places a
walker can get to from the spawn, the timed run can be run in time, and no
journal trip lands anyone somewhere they cannot stand.

    python3 util/content/test_luanti_web_expedition.py
"""

from __future__ import annotations

import pathlib
import shutil
import subprocess
import sys

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
	sys.path.insert(0, str(SCRIPT_DIR))

from mts_to_text import read_mts
from test_luanti_web_maps import SCHEM_DIR, World, assert_true

# Nodes a traveller must not arrive standing in or on.
UNSAFE = ("lava", "water", "fire", "ember", "juice")
# A walker covers about this many nodes a second.
WALK_SPEED = 4.0
# How far a player's hand reaches, from eyes this far above the feet cell.
REACH = 4.0
EYE = 1.1


def run_lua() -> list[list[str]] | None:
	for binary in ("lua5.1", "lua", "luajit"):
		if shutil.which(binary):
			result = subprocess.run(
				[binary, str(SCRIPT_DIR / "test_luanti_web_expedition.lua")],
				capture_output=True, text=True, check=False)
			sys.stderr.write(result.stderr)
			assert_true(result.returncode == 0,
				"test_luanti_web_expedition.lua failed")
			return [line.split() for line in result.stdout.splitlines()]
	return None


def load(map_id: str) -> World:
	return World(read_mts((SCHEM_DIR / f"map_{map_id}.mts").read_bytes()))


def check_spawn(world: World, map_id: str, spawn: tuple[int, int, int]) -> None:
	x, y, z = spawn
	assert_true(world.standable(x, y, z),
		f"{map_id}: fast travel to {spawn} is not somewhere to stand")
	for cell in ((x, y - 1, z), (x, y, z), (x, y + 1, z)):
		name = world.at(*cell)
		assert_true(not any(word in name for word in UNSAFE),
			f"{map_id}: fast travel to {spawn} lands in or on {name}")


def check_interact(world: World, reachable: dict, label: str,
		pos: tuple[int, int, int], node: str) -> None:
	assert_true(world.at(*pos) == node,
		f"{label}: expected {node} at {pos}, found {world.at(*pos)}")
	assert_true(any(
		(x - pos[0]) ** 2 + (y + EYE - pos[1]) ** 2 + (z - pos[2]) ** 2
			<= REACH ** 2 for x, y, z in reachable),
		f"{label}: nowhere to punch {node} at {pos} from")


def main() -> int:
	lines = run_lua()
	if lines is None:
		print("  (no Lua interpreter; skipped test_luanti_web_expedition)")
		return 0

	worlds, spawns, reachable = {}, {}, {}
	for line in lines:
		if line and line[0] == "SPAWN":
			map_id = line[1]
			spawns[map_id] = tuple(int(v) for v in line[2:5])
			worlds[map_id] = load(map_id)
			check_spawn(worlds[map_id], map_id, spawns[map_id])

	def walk(map_id: str) -> dict:
		if map_id not in reachable:
			reachable[map_id] = worlds[map_id].walk_distances(spawns[map_id])
		return reachable[map_id]

	starts = {}
	targets = 0
	for line in lines:
		if not line or line[0] != "TARGET":
			continue
		_, map_id, objective, kind, x, y, z, extra = line
		pos = (int(x), int(y), int(z))
		world = worlds[map_id]
		label = f"{map_id}/{objective}"
		targets += 1
		if kind == "interact":
			check_interact(world, walk(map_id), label, pos, extra)
		elif kind == "dig":
			found = [(cx, cy, cz)
				for cy in range(world.sy) for cz in range(world.sz)
				for cx in range(world.sx) if world.at(cx, cy, cz) == extra]
			assert_true(found, f"{label}: no {extra} on the map")
			walked = walk(map_id)
			assert_true(any(any(
				(x2 - cx) ** 2 + (y2 + EYE - cy) ** 2 + (z2 - cz) ** 2 <= REACH ** 2
				for x2, y2, z2 in walked) for cx, cy, cz in found),
				f"{label}: no {extra} can be reached")
		else:
			assert_true(pos in walk(map_id),
				f"{label}: {kind} {pos} cannot be walked to from the spawn "
				f"(node {world.at(*pos)!r} over {world.at(pos[0], pos[1] - 1, pos[2])!r})")
			if kind == "start":
				starts[objective] = pos
			elif kind == "finish":
				distances = world.walk_distances(starts[objective])
				assert_true(pos in distances,
					f"{label}: no way from the start to the finish")
				seconds = distances[pos] / WALK_SPEED
				limit = float(extra)
				assert_true(seconds <= limit * 0.75,
					f"{label}: walking it takes {seconds:.0f} s of {limit:.0f}")
				assert_true(seconds >= limit * 0.25,
					f"{label}: {limit:.0f} s is no challenge for {seconds:.0f} s of walking")

	assert_true(targets >= 12, f"only {targets} objective targets")
	print(f"ok {len(spawns)} fast-travel points, {targets} objective targets")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
