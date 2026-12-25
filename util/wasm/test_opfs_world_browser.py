#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors

"""Browser acceptance test for world databases on OPFS.

The engine keeps a world's SQLite databases in the Origin Private File System
(src/database/sqlite_vfs_opfs.cpp, client/web/library_opfs_vfs.js) and moves
worlds saved by older builds there from IDBFS once (client/web/worlds.js,
client/web/storage.js). This drives one browser profile through:

  1. a world played with ?storage=idbfs (the old layout), a node set in it by a
     probe world mod and saved to IDBFS;
  2. a normal load moving that world to OPFS: a backup archive first, the
     copies verified byte for byte, the IDBFS copies gone; the probe finds the
     node and sets a second one;
  3. a second tab on the same world: the launcher refuses it, and so does the
     engine when the launcher's check is bypassed, with a readable message and
     no harm to the world the first tab is playing;
  4. after a reload, export and import as a copy (same bytes), rename,
     duplicate and delete of the copies, each leaving OPFS as it should;
  5. the original world played again: both nodes are there.

Run after a WASM build:

  python3 util/wasm/test_opfs_world_browser.py --browser "$(command -v google-chrome)"
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
from pathlib import Path
import re
import threading
import time
import zipfile

from playwright.sync_api import Page, sync_playwright

from gl_console import check_draws
from serve import create_server
from test_first_playable import (DATABASES, READ_WORLD_FILE, WORLDS, digest, format_page_error,
	wait_for_launcher, wait_for_saves, wait_for_world, wait_until_closed)

GAME = "luanti_web"
WORLD = f"{WORLDS}/{GAME}"
PROBE_DIR = f"{WORLD}/worldmods/opfs_probe"
NODE = "lw_nodes:stone_brick"
REFUSAL = "open in another browser tab or window"

# Two positions above the island, set one per session. The probe logs what it
# finds there on every join, so a later session reads back what an earlier one
# saved.
PROBE_LUA = r"""
-- written by util/wasm/test_opfs_world_browser.py; not part of the game
local PROBES = {vector.new(2, 40, 22), vector.new(4, 40, 22)}
local PLACE = %(place)d
local NODE = "%(node)s"

core.register_on_joinplayer(function()
	core.emerge_area(PROBES[1], PROBES[2], function(_, _, remaining)
		if remaining > 0 then
			return
		end
		local seen = {}
		for i, pos in ipairs(PROBES) do
			seen[i] = core.get_node(pos).name
		end
		core.log("action", "[opfs_probe] seen " .. table.concat(seen, " "))
		if PLACE > 0 then
			core.set_node(PROBES[PLACE], {name = NODE})
			core.log("action", "[opfs_probe] placed " .. PLACE)
		end
	end)
end)
"""
PROBE_CONF = "name = opfs_probe\ndescription = OPFS persistence probe (test only)\n"
SEEN = re.compile(r"\[opfs_probe\] seen (\S+) (\S+)")


def write_probe(page: Page, place: int) -> None:
	page.evaluate("""([dir, lua, conf]) => {
		FS.mkdirTree(dir);
		FS.writeFile(dir + "/init.lua", lua);
		FS.writeFile(dir + "/mod.conf", conf);
	}""", [PROBE_DIR, PROBE_LUA % {"place": place, "node": NODE}, PROBE_CONF])


def wait_for_line(page: Page, console: list[str], start: int, pattern: str,
		timeout_s: float = 180) -> re.Match:
	deadline = time.monotonic() + timeout_s
	regex = re.compile(pattern)
	while time.monotonic() < deadline:
		for line in console[start:]:
			match = regex.search(line)
			if match:
				return match
		page.wait_for_timeout(250)
	raise AssertionError(f"no console line matched {pattern!r}")


def require_running(console: list[str], what: str) -> None:
	"""Fail at the step where the engine died, not at a later comparison."""
	aborted = [line[:300] for line in console if "Aborted(" in line]
	assert not aborted, f"the engine aborted {what}: {aborted}"


def play(page: Page, console: list[str], place: int) -> tuple[str, str]:
	"""Play the world with the probe; return what it saw at the two positions."""
	write_probe(page, place)
	start = len(console)
	page.click("#luanti-play-button")
	wait_for_world(page, console)
	seen = wait_for_line(page, console, start, SEEN.pattern)
	if place:
		wait_for_line(page, console, start, rf"\[opfs_probe\] placed {place}\b")
	return seen.group(1), seen.group(2)


def digests(page: Page, world: str) -> dict[str, str | None]:
	"""SHA-256 of each database of a world (and its journal), wherever it lives."""
	return page.evaluate("""async ([world, names]) => {
		const read = %s;
		const out = {};
		for (const name of names)
			for (const suffix of ["", "-journal", "-wal"]) {
				const bytes = await read(world + "/" + name + suffix);
				out[name + suffix] = bytes ? Array.from(new Uint8Array(
					await crypto.subtle.digest("SHA-256", bytes)),
					part => part.toString(16).padStart(2, "0")).join("") : null;
			}
		return out;
	}""" % READ_WORLD_FILE, [world, list(DATABASES)])


def memfs_entries(page: Page, world: str) -> list[str]:
	return page.evaluate("""dir => FS.analyzePath(dir).exists ?
		FS.readdir(dir).filter(n => n !== "." && n !== "..").sort() : []""", world)


def opfs_entries(page: Page, name: str) -> list[str]:
	return sorted(page.evaluate("name => Module.luantiStorage.worldEntries(name)", name))


def backend(page: Page) -> str:
	return page.evaluate("Module.luantiStorage.backend()")


def run(context, base: str, console: list[str], second_console: list[str],
		page_errors: list[str]) -> dict:
	page = context.new_page()
	page.on("console", lambda message: console.append(message.text))
	page.on("pageerror", lambda error: page_errors.append(format_page_error(error)))
	# The smallest view range: less to generate, so less waiting on saves.
	url = f"{base}?game={GAME}&view=60"

	# 1. The old layout: everything on IDBFS.
	page.goto(url + "&storage=idbfs", wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	assert backend(page) == "idbfs", page.evaluate("Module.luantiStorage.reason()")
	first = play(page, console, 1)
	assert first[0] != NODE, f"the probe position was already set: {first}"
	wait_for_saves(page, f"{WORLD}/map.sqlite")
	require_running(console, "while playing on IDBFS")
	assert "map.sqlite" in memfs_entries(page, WORLD), memfs_entries(page, WORLD)

	# What IDBFS holds, read with the engine stopped and nothing migrated yet.
	# A sync the old page had in flight may land after the next page has
	# read IndexedDB, so load twice and read the second copy.
	page.reload(wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	page.wait_for_timeout(3000)
	page.reload(wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	assert backend(page) == "idbfs"
	assert page.evaluate("Module.luantiWorlds.migration().migrated") == []
	legacy = digests(page, WORLD)
	assert legacy["map.sqlite"] and legacy["players.sqlite"], legacy

	# 2. A normal load moves the world to OPFS before the launcher unlocks.
	page.goto(url, wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	assert backend(page) == "opfs", page.evaluate("Module.luantiStorage.reason()")
	report = page.evaluate("Module.luantiWorlds.migration()")
	moved = sorted(name for name in DATABASES if legacy[name])
	assert sorted(report["migrated"]) == sorted(f"{GAME}/{name}" for name in moved), report
	assert report["failed"] == [] and report["backups"] == [GAME], report
	left = [n for n in memfs_entries(page, WORLD) if ".sqlite" in n]
	assert left == [], f"IDBFS copies left behind: {left}"
	assert "world.mt" in memfs_entries(page, WORLD), "world.mt stays on IDBFS"
	migrated = digests(page, WORLD)
	for name in moved:
		assert migrated[name] == legacy[name], (name, legacy, migrated)
	assert not any(n.endswith(".migrating") for n in opfs_entries(page, GAME)), opfs_entries(page, GAME)

	# The backup taken before the move holds the IDBFS bytes.
	backups = page.evaluate("Module.luantiWorlds.backups('luanti_web')")
	assert len(backups) == 1 and backups[0]["size"] > 0, backups
	archive = base64.b64decode(page.evaluate("""async name => {
		const file = await Module.luantiWorlds.backupFile("luanti_web", name);
		const bytes = new Uint8Array(await file.arrayBuffer());
		let text = "";
		for (let i = 0; i < bytes.length; i += 32768)
			text += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
		return btoa(text);
	}""", backups[0]["name"]))
	with zipfile.ZipFile(io.BytesIO(archive)) as zf:
		assert zf.testzip() is None
		for name in moved:
			assert hashlib.sha256(zf.read(f"world/{name}")).hexdigest() == legacy[name], name

	second = play(page, console, 2)
	assert second[0] == NODE, f"the node set on IDBFS did not survive the move: {second}"
	assert second[1] != NODE, second
	wait_for_saves(page, f"{WORLD}/map.sqlite")
	require_running(console, "while playing on OPFS")
	locks = page.evaluate("async () => (await navigator.locks.query()).held.map(l => l.name)")
	assert f"luanti-db:worlds/{GAME}/map.sqlite" in locks, locks

	# 3. A second tab on the same world is refused, first by the launcher...
	other = context.new_page()
	other.on("console", lambda message: second_console.append(message.text))
	other.on("pageerror", lambda error: page_errors.append("second tab: " + format_page_error(error)))
	other.goto(url, wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(other)
	assert other.evaluate("Module.luantiWorlds.inUse('luanti_web')") is True
	assert other.evaluate("Module.luantiWorlds.migration().migrated") == []
	other.wait_for_selector(f'.world-entry[data-world="{GAME}"]', timeout=60_000)
	assert "Open in another tab" in other.inner_text(f'.world-entry[data-world="{GAME}"]')
	other.click("#luanti-play-button")
	other.wait_for_function("text => document.getElementById('luanti-launch-error').textContent.includes(text)",
		arg=REFUSAL, timeout=60_000)
	assert not other.evaluate("Module.luantiLauncher.getState().started")

	# ...then by the engine, when only the databases stand in the way.
	other.evaluate("Module.luantiWorlds.inUse = async () => false")
	start = len(second_console)
	other.click("#luanti-play-button")
	wait_for_line(other, second_console, start, REFUSAL, timeout_s=300)
	# The page says why, not only the log.
	other.wait_for_function("text => document.getElementById('luanti-loading-status').textContent.includes(text)",
		arg=REFUSAL, timeout=30_000)
	other.wait_for_timeout(3000)
	require_running(second_console, "in the refused tab")
	refused_tab = {"page": other.inner_text("#luanti-loading-status"),
		"engine": next(line for line in second_console[start:] if REFUSAL in line)[:200]}
	other.close()

	# The first tab kept playing and its world is whole.
	assert page.evaluate("Module.luantiLauncher.getState().phase") == "playing"
	wait_for_saves(page, f"{WORLD}/map.sqlite")
	require_running(console, "while the second tab was refused")

	# 4. Library operations on OPFS, with the engine stopped.
	page.reload(wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	wait_until_closed(page, WORLD)
	report = page.evaluate("Module.luantiWorlds.migration()")
	assert report["migrated"] == [] and report["failed"] == [], report
	original = digests(page, WORLD)
	copy = page.evaluate("""async () => {
		const lib = Module.luantiWorlds;
		const blob = await lib.exportWorld("luanti_web");
		return (await lib.importArchive(blob, {name: "OPFS copy"})).name;
	}""")
	assert copy == "OPFS copy", copy
	copied = digests(page, f"{WORLDS}/OPFS copy")
	for name in DATABASES:
		assert copied[name] == original[name], (name, original, copied)
	assert set(DATABASES) <= set(opfs_entries(page, "OPFS copy")), opfs_entries(page, "OPFS copy")
	assert not [n for n in memfs_entries(page, f"{WORLDS}/OPFS copy") if ".sqlite" in n]

	page.evaluate("Module.luantiWorlds.rename('OPFS copy', 'OPFS renamed')")
	assert opfs_entries(page, "OPFS copy") == [] and memfs_entries(page, f"{WORLDS}/OPFS copy") == []
	renamed = digests(page, f"{WORLDS}/OPFS renamed")
	assert all(renamed[name] == original[name] for name in DATABASES), renamed
	twin = page.evaluate("async () => (await Module.luantiWorlds.duplicate('OPFS renamed')).name")
	twinned = digests(page, f"{WORLDS}/{twin}")
	assert all(twinned[name] == original[name] for name in DATABASES), twinned
	for name in ("OPFS renamed", twin):
		page.evaluate("name => Module.luantiWorlds.remove(name)", name)
		assert opfs_entries(page, name) == [], (name, opfs_entries(page, name))
		assert memfs_entries(page, f"{WORLDS}/{name}") == [], name
	names = page.evaluate("async () => (await Module.luantiWorlds.list()).map(w => w.name)")
	assert names == [GAME], names
	assert digests(page, WORLD) == original, "the library operations touched the original"

	# 5. Both nodes are still there.
	final = play(page, console, 0)
	assert final == (NODE, NODE), final
	require_running(console, "in the last session")
	page.close()
	return {"migrated": sorted(moved), "backup": backups[0]["size"], "refused": refused_tab,
		"archiveBytes": len(archive)}


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__,
		formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--browser", default=None,
		help="browser executable (default: Playwright's own Chromium)")
	parser.add_argument("--build", default="build-wasm")
	parser.add_argument("--headed", action="store_true")
	args = parser.parse_args()

	repo = Path(__file__).resolve().parents[2]
	output = (repo / args.build / "bin").resolve()
	if not (output / "luanti.html").exists():
		parser.error(f"generated client not found under {output}")

	console: list[str] = []
	second_console: list[str] = []
	page_errors: list[str] = []
	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		thread = threading.Thread(target=server.serve_forever, daemon=True)
		thread.start()
		try:
			with sync_playwright() as playwright:
				launch: dict[str, object] = {"headless": not args.headed,
					"args": ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader",
						"--enable-unsafe-swiftshader"]}
				if args.browser:
					launch["executable_path"] = args.browser
				browser = playwright.chromium.launch(**launch)
				# One profile for every step: both tabs share its OPFS, IndexedDB
				# and Web Locks, as two tabs of one browser do.
				context = browser.new_context(viewport={"width": 1280, "height": 720})
				base = f"http://127.0.0.1:{server.server_address[1]}/luanti.html"
				try:
					result = run(context, base, console, second_console, page_errors)
				except BaseException:
					print("console tail at failure:\n" + "\n".join(line[:200] for line in console[-40:]))
					if second_console:
						print("second tab console tail:\n" + "\n".join(
							line[:200] for line in second_console[-25:]))
					raise
				finally:
					browser.close()
		finally:
			server.shutdown()

	assert not page_errors, {"pageErrors": page_errors}
	check_draws(console + second_console)
	print(f"OPFS world test passed: {result}")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
