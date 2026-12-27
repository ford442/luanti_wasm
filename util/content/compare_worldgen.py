#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Checks that two versions of the games generate the same world.

For a change to *how* a showcase game generates that must not change *what* it
generates. A native server makes a fresh world twice -- with the games and
builtin/ of a baseline git ref, and with those of the working tree -- and
compares, for every mapblock of the area: node names, param2 and light; every
node's metadata (infotext); and which node timers are running. For luanti_web
it also runs `/lw_schem place` and `/lw_export` and compares their results, and
opens the baseline's world with the working tree's games, as an existing save
would be.

    cmake -S . -B build-server -DBUILD_CLIENT=FALSE -DBUILD_SERVER=TRUE \\
        -DRUN_IN_PLACE=TRUE -DCMAKE_BUILD_TYPE=Release
    cmake --build build-server --parallel 4
    python3 util/content/compare_worldgen.py --baseline origin/main

Not run by CI: a change that edits a map on purpose would fail it.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import pathlib
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
DUMP_MOD = pathlib.Path(__file__).resolve().parent / "worldgen_dump"

# The blocks to compare, as node positions of the first and last block: the box
# each game writes into, and at least a mapchunk (80 nodes, the first one from
# -32) of what lies around it. luanti_web's is the atlas.
AREAS = {
	"luanti_web": ((-192, -32, -192), (287, 47, 207)),
	"flower_island": ((-112, -32, -112), (127, 47, 127)),
	"rollercoaster": ((-112, -32, -112), (127, 47, 127)),
	"log_ride": ((-112, -32, -112), (127, 47, 127)),
	"spire_tunnel": ((-112, -32, -112), (127, 127, 127)),
}


def extract(ref: str, target: pathlib.Path) -> None:
	"""games/ and builtin/ of a git ref."""
	archive = subprocess.run(["git", "-C", str(ROOT), "archive", ref, "games", "builtin"],
		check=True, capture_output=True).stdout
	with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
		tar.extractall(target, filter="data")


def install(server: pathlib.Path, tree: pathlib.Path) -> None:
	"""A run-in-place layout: the server finds games/ and builtin/ beside bin/."""
	(tree / "bin").mkdir(parents=True, exist_ok=True)
	shutil.copy2(server, tree / "bin" / "luantiserver")


def run(tree: pathlib.Path, world: pathlib.Path, game: str) -> str:
	low, high = AREAS[game]
	world.mkdir(parents=True, exist_ok=True)
	if not (world / "world.mt").exists():
		(world / "world.mt").write_text(f"gameid = {game}\nbackend = sqlite3\n")
	mod = world / "worldmods" / "worldgen_dump"
	shutil.rmtree(mod, ignore_errors=True)
	shutil.copytree(DUMP_MOD, mod)
	# No depends: it names no game mod until the server is running, and
	# luanti_web's last_mod may not be depended on.
	(mod / "mod.conf").write_text("name = worldgen_dump\n")
	config = world.parent / f"{world.name}.conf"
	config.write_text("".join(f"{key} = {value}\n" for key, value in {
		"compare_min": "(%d,%d,%d)" % low,
		"compare_max": "(%d,%d,%d)" % high,
		"compare_commands": "true" if game == "luanti_web" else "false",
		"fixed_map_seed": "1",
		# One emerge thread: chunks are generated, and so lit, in one order.
		"num_emerge_threads": "1",
		# Queued liquids stay queued: what flows depends on the server's clock.
		"liquid_update": "1000000",
		"server_announce": "false",
		"enable_ipv6": "false",
		"ipv6_server": "false",
		"max_forceloaded_blocks": "0",
	}.items()))
	log = world.parent / f"{world.name}.log"
	log.unlink(missing_ok=True)
	command = [str(tree / "bin" / "luantiserver"), "--world", str(world),
		"--config", str(config), "--logfile", str(log), "--port", "0"]
	result = subprocess.run(command, capture_output=True, text=True, timeout=900)
	output = result.stdout + result.stderr
	if result.returncode != 0 or "ERROR[" in output or not (world / "dump-generated.txt").exists():
		sys.exit(f"{game}: the server failed (exit {result.returncode}); see {log}\n"
			+ "\n".join(output.splitlines()[-30:]))
	return "\n".join(line.split("[worldgen_dump] ", 1)[1]
		for line in output.splitlines() if "[worldgen_dump] " in line)


def same(label: str, before: pathlib.Path, after: pathlib.Path) -> bool:
	a = before.read_text().splitlines()
	b = after.read_text().splitlines()
	if a == b:
		kinds = [line.split(" ", 1)[0] for line in a]
		print(f"  {label}: identical ({kinds.count('content')} blocks, "
			f"{kinds.count('meta')} nodes with metadata, "
			f"{kinds.count('timer')} running timers)")
		return True
	only_a = sorted(set(a) - set(b))
	only_b = sorted(set(b) - set(a))
	print(f"  {label}: DIFFERS: {len(only_a)} lines only before, "
		f"{len(only_b)} only after")
	for line in only_a[:8]:
		print(f"    - {line[:160]}")
	for line in only_b[:8]:
		print(f"    + {line[:160]}")
	return False


def digest(path: pathlib.Path) -> str:
	return hashlib.sha256(path.read_bytes()).hexdigest()


def compare(game: str, trees: dict[str, pathlib.Path], work: pathlib.Path) -> bool:
	worlds = {side: work / "worlds" / f"{game}-{side}" for side in trees}
	for side, tree in trees.items():
		print(f"{game} ({side}): {run(tree, worlds[side], game)}")
	ok = same("fresh world", worlds["before"] / "dump-generated.txt",
		worlds["after"] / "dump-generated.txt")
	if game != "luanti_web":
		return ok
	ok = same("after /lw_schem place", worlds["before"] / "dump-restamped.txt",
		worlds["after"] / "dump-restamped.txt") and ok
	exports = {side: world / "schems" / "lw_showcase.mts" for side, world in worlds.items()}
	identical = digest(exports["before"]) == digest(exports["after"])
	print(f"  /lw_export: {'identical' if identical else 'DIFFERS'}")
	ok = identical and ok
	# An existing save: the baseline's world, opened by the new games.
	existing = work / "worlds" / f"{game}-existing"
	shutil.copytree(worlds["before"], existing)
	shutil.copy2(existing / "dump-restamped.txt", existing / "saved.txt")
	(existing / "dump-generated.txt").unlink()
	run(trees["after"], existing, game)
	# It starts from the restamped world, so that is what it has to find.
	return same("existing world reopened", existing / "saved.txt",
		existing / "dump-generated.txt") and ok


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__,
		formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--baseline", required=True,
		help="git ref whose games/ and builtin/ are the expected output")
	parser.add_argument("--server", default=str(ROOT / "bin" / "luantiserver"))
	parser.add_argument("--game", action="append", choices=sorted(AREAS),
		help="only this game (repeatable); default: all")
	parser.add_argument("--keep", help="work in this directory and keep it")
	args = parser.parse_args()
	server = pathlib.Path(args.server).resolve()
	if not server.is_file():
		parser.error(f"no server at {server}; build one first (see --help)")

	work = pathlib.Path(args.keep).resolve() if args.keep else \
		pathlib.Path(tempfile.mkdtemp(prefix="worldgen-"))
	shutil.rmtree(work / "worlds", ignore_errors=True)
	trees = {"before": work / "before", "after": work / "after"}
	for tree in trees.values():
		shutil.rmtree(tree, ignore_errors=True)
		tree.mkdir(parents=True)
	extract(args.baseline, trees["before"])
	shutil.copytree(ROOT / "games", trees["after"] / "games")
	shutil.copytree(ROOT / "builtin", trees["after"] / "builtin")
	for tree in trees.values():
		install(server, tree)

	try:
		failed = [game for game in (args.game or AREAS) if not compare(game, trees, work)]
	finally:
		if not args.keep:
			shutil.rmtree(work, ignore_errors=True)
	if failed:
		print("DIFFERENT: " + ", ".join(failed))
		return 1
	print("the same worlds, before and after")
	return 0


if __name__ == "__main__":
	sys.exit(main())
