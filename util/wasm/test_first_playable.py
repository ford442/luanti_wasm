#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Automate the browser First Playable Smoke Test gate.

This drives the generated client through checklist steps 2-7 of the
"First Playable Smoke Test" documented in doc/compiling/wasm.md:

  2. the page loads without JS/WASM errors
  3. IDBFS hydration completes before the launcher unlocks
  4. the launcher accepts input and the browser main thread never freezes
  5. a new singleplayer world is created in the selected game (the
     luanti_web showcase by default; --game devtest still exercises the bare
     engine sandbox)
  6. the world loads, keyboard and mouse input reach the engine, and nodes
     are placed and dug in it
  7. the tab is reloaded and the same world (and minetest.conf) come back

Singleplayer also stays inside the page: the internal server and its client talk
over an in-process loopback, so no WebSocket is opened at any point, reloads
included, and the multiplayer proxy transport stays disabled
(src/network/socket.cpp, client/web/network.js).

Step 1 is provided by util/wasm/serve.py. Step 8 (a setting written by the
engine's own settings UI) stays in the manual gate; this script only proves
that a minetest.conf on the persistent filesystem survives a reload and is
read back by the engine.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil
import threading
import time

from playwright.sync_api import Page, sync_playwright

from gl_console import check_draws
from serve import create_server

# The launcher names a singleplayer world after the game it was created with.
WORLDS = "/home/web_user/.luanti/worlds"
CONFIG = "/home/web_user/.luanti/minetest.conf"

# A node each game is guaranteed to have, so the place/dig steps do not depend
# on whatever happens to be in the starting inventory.
PLACE_ITEMS = {
	"luanti_web": "lw_nodes:stone_brick",
	"devtest": "basenodes:stone",
}
# The tool each game digs with. None means the empty hand: luanti_web's hand
# digs every group quickly. Never trust the starting hotbar: luanti_web puts
# the lw_tools:param2 authoring tool in slot 1, and its on_use swallows the
# left click, so nothing is ever dug.
DIG_ITEMS = {
	"luanti_web": None,
	"devtest": "basetools:pick_mese",
}
# After /clearinv the place item lands in slot 1 and the dig item in slot 2,
# so an absent dig item leaves slot 2 empty, i.e. the hand.
PLACE_SLOT = "1"
DIG_SLOT = "2"
DEFAULT_GAME = "luanti_web"
# default_privs applies when the world's player record is created, so the
# configuration file has to be in place before the world is ever launched.
CONFIG_TEXT = (
	"# written by util/wasm/test_first_playable.py\n"
	"default_privs = interact, shout, give, settime, fly, fast\n"
	"name = \n"
)
PLACE_TARGET = 10
DIG_TARGET = 5
# Pointer-lock look. SDL reads the relative movement of a mouse event, so a
# synthetic event is the only way to turn the view by a known amount without
# also sending the opposite delta on the way back.
LOOK = """([x, y]) => Module.canvas.dispatchEvent(new MouseEvent("mousemove", {
	bubbles: true, movementX: x, movementY: y, clientX: 640, clientY: 360}))"""


def format_page_error(error: object) -> str:
	return str(getattr(error, "stack", None) or error)


def wait_for_launcher(page: Page) -> None:
	"""Wait until hydration finished and the launcher is usable."""
	page.wait_for_function(
		"Module.luantiPersistence?.getState().state === 'ready'", timeout=120_000)
	page.wait_for_function(
		"Module.luantiLauncher?.getState().runtimeReady === true", timeout=120_000)


def wait_for_world(page: Page, console: list[str]) -> None:
	"""Wait until the engine is in the world, not merely loading it."""
	page.wait_for_function(
		"Module.luantiLauncher?.getState().phase === 'playing'", timeout=300_000)
	deadline = time.monotonic() + 300
	while time.monotonic() < deadline:
		if any("World ready; entering game loop" in line for line in console):
			return
		page.wait_for_timeout(500)
	raise AssertionError("the engine never reported a ready world")


def sync_filesystem(page: Page) -> None:
	page.evaluate("""async () => {
		await Module.luantiPersistence.requestSync({
			reason: "external", urgent: true});
	}""")


# Reads a file of the persistent tree by its engine path. A world's SQLite
# databases live in OPFS when the browser has it (client/web/storage.js,
# src/database/sqlite_vfs_opfs.cpp), everything else in the IDBFS-backed tree.
# Resolves to null when the file does not exist.
READ_WORLD_FILE = """async path => {
	const prefix = %s + "/";
	const storage = Module.luantiStorage;
	const rel = path.startsWith(prefix) ? path.slice(prefix.length) : "";
	const slash = rel.indexOf("/");
	if (storage && storage.backend() === "opfs" && slash > 0 &&
			slash === rel.lastIndexOf("/") && storage.isDatabase(rel.slice(slash + 1))) {
		const file = await storage.file(rel.slice(0, slash), rel.slice(slash + 1));
		return file ? new Uint8Array(await file.arrayBuffer()) : null;
	}
	return FS.analyzePath(path).exists ? FS.readFile(path) : null;
}""" % json.dumps(WORLDS)

# The engine's databases; each may have a journal next to it.
DATABASES = ("map.sqlite", "players.sqlite", "auth.sqlite", "mod_storage.sqlite")


def digest(page: Page, path: str) -> str:
	return page.evaluate("""async path => {
		const read = %s;
		const bytes = await read(path);
		if (!bytes)
			throw new Error(path + " does not exist");
		const hash = await crypto.subtle.digest("SHA-256", bytes);
		return Array.from(new Uint8Array(hash),
			part => part.toString(16).padStart(2, "0")).join("");
	}""" % READ_WORLD_FILE, path)


def file_size(page: Page, path: str) -> int:
	"""The size of a file of the persistent tree, 0 when it does not exist."""
	return page.evaluate("""async path => {
		const read = %s;
		const bytes = await read(path);
		return bytes ? bytes.length : 0;
	}""" % READ_WORLD_FILE, path)


def databases_on_opfs(page: Page) -> bool:
	return page.evaluate("Module.luantiStorage?.backend() === 'opfs'")


def wait_until_closed(page: Page, world: str, timeout_s: float = 30.0) -> None:
	"""Wait until no page has the world's databases open.

	A reload starts the new page while the old page's workers may still be
	finishing a save (about two seconds in Chrome); read the files only after
	they let go.
	"""
	name = world.rstrip("/").rsplit("/", 1)[-1]
	deadline = time.monotonic() + timeout_s
	while page.evaluate("name => Module.luantiWorlds.inUse(name)", name):
		if time.monotonic() > deadline:
			raise AssertionError(f"{name} stayed open for {timeout_s:.0f} s after a reload")
		page.wait_for_timeout(250)


def wait_for_saves(page: Page, path: str, saves: int = 2, quiet_s: float = 12.0,
		timeout_s: float = 180.0) -> None:
	"""Wait until a running engine has saved what changed before this call.

	A busy world (luanti_web: ABMs, node timers, mod storage) is written every
	save cycle and never goes quiet; a quiet one (a flat devtest world) is
	written once and then left alone. So this returns after `saves` changes to
	the file -- the last of them from a save cycle that started after this
	call -- or once the file has not changed for `quiet_s`, more than two
	server_map_save_interval (5.3 s): anything changed before the call would
	have been saved by then. The writes then get a moment to finish, and the
	persistent tree is synced for a database still on IDBFS.
	"""
	deadline = time.monotonic() + timeout_s
	last = digest(page, path)
	last_change = time.monotonic()
	seen = 0
	while seen < saves and time.monotonic() - last_change < quiet_s:
		if time.monotonic() > deadline:
			raise AssertionError(f"{path} kept changing without {saves} saves in {timeout_s:.0f} s")
		page.wait_for_timeout(1000)
		now = digest(page, path)
		if now != last:
			last = now
			last_change = time.monotonic()
			seen += 1
	page.wait_for_timeout(3000)
	sync_filesystem(page)


def grab_pointer(page: Page) -> None:
	page.click("#canvas", position={"x": 640, "y": 360})
	page.wait_for_function(
		"document.pointerLockElement === Module.canvas", timeout=30_000)


def send_chat(page: Page, console: list[str], command: str,
		marker: str | None = None) -> None:
	"""Type a chat command, retrying until the server acknowledges it.

	The first key presses after entering a world are routinely dropped while
	the engine is still catching up on its first server steps, so this retries
	instead of asserting on a single attempt.
	"""
	name = command.split()[0].lstrip("/")
	# The engine logs this for every game (serverpackethandler / chat handling);
	# devtest's own "Caught command" line does not exist in luanti_web.
	# /giveme logs "invoked /giveme"; other commands pass their own marker.
	marker = marker or f"invoked /{name}"
	for _ in range(6):
		start = len(console)
		page.keyboard.press("t")
		page.wait_for_timeout(1500)
		page.keyboard.type(command, delay=60)
		page.wait_for_timeout(500)
		page.keyboard.press("Enter")
		page.wait_for_timeout(3000)
		if any(marker in line for line in console[start:]):
			return
	tail = "\n".join(line[:200] for line in console[-25:])
	raise AssertionError(
		f"the engine never handled the chat command {command}\n"
		f"console tail:\n{tail}")


def look(page: Page, yaw: int, pitch: int) -> None:
	"""Turn the view by a relative amount, in pointer-lock movement units.

	The engine turns the view by mouse_sensitivity, 0.2 degrees per unit: 450
	units are a quarter turn, and the pitch clamps just short of straight down.
	"""
	page.evaluate(LOOK, [yaw, pitch])
	page.wait_for_timeout(300)


def count(console: list[str], start: int, needle: str) -> int:
	return sum(1 for line in console[start:] if needle in line)


def place_nodes(page: Page, console: list[str]) -> int:
	"""Try to place nodes on the ground in front of the player.

	The view is aimed down first, then swept, because the terrain under a
	fresh spawn is not known in advance.
	"""
	start = len(console)
	page.keyboard.press(PLACE_SLOT)
	page.wait_for_timeout(800)
	# Aim at the ground a couple of nodes ahead, not the horizon: the
	# 2026-11-05 runs clicked while pointing at air, which says nothing
	# about #32. 25 units is roughly 45 degrees down.
	look(page, 0, 25)
	for attempt in range(48):
		if count(console, start, "places node") >= PLACE_TARGET:
			break
		if attempt and attempt % 8 == 0:
			look(page, 20, 0)
		page.mouse.down(button="right")
		page.wait_for_timeout(200)
		page.mouse.up(button="right")
		page.wait_for_timeout(400)
	page.wait_for_timeout(2000)
	return count(console, start, "places node")


def dig_nodes(page: Page, console: list[str]) -> int:
	"""Dig the ground around the player, with the game's dig tool."""
	start = len(console)
	page.keyboard.press(DIG_SLOT)
	page.wait_for_timeout(800)
	# The ground a step away, half-way down: in reach on flat ground too, which
	# a few degrees below the horizon is not. Turn after every click, so that
	# the nodes come from a circle around the player and not from one hole or
	# from under their feet (the showcase hub's floor is thin).
	look(page, 0, 225)
	for attempt in range(40):
		if count(console, start, "digs ") >= DIG_TARGET:
			break
		if attempt:
			look(page, 150, 0)
		page.mouse.down(button="left")
		page.wait_for_timeout(600)
		page.mouse.up(button="left")
		page.wait_for_timeout(300)
	# The server log trails the input under load (a digs line was seen 7 s
	# after the click on a busy host), so poll instead of a fixed wait.
	deadline = time.monotonic() + 30
	while time.monotonic() < deadline and count(console, start, "digs ") < DIG_TARGET:
		page.wait_for_timeout(500)
	dug = count(console, start, "digs ")
	if dug < DIG_TARGET:
		quiet = [line[:200] for line in console[start:]
			if "Loopback UDP" not in line][-25:]
		print("dig step saw:\n" + "\n".join(quiet))
		print("pointer lock:", page.evaluate(
			"document.pointerLockElement === Module.canvas"))
	return dug


def read_stalls(page: Page) -> dict:
	"""The longest server step and the worst reported stall since the first frame.

	Module.luantiPerf (client/web/perf.js) records both for every frame drawn:
	`serverStepMs` is the longest Server::AsyncRunStep that ended in the frame,
	including time spent waiting for the script lock an emerge thread holds
	while it runs on_generated, and `worstStall` is the longest batch of server
	Lua callbacks or schematic place."""
	return page.evaluate("""() => {
		const summary = Module.luantiPerf.summary({since: 0});
		return {frames: summary.frames, serverStepMs: summary.serverStepMs.max,
			worstStall: summary.worstStall};
	}""")


def run(page: Page, url: str, console: list[str], screenshots: Path | None,
		require_place: bool, game: str, scale: str | None, force_slow_scale: bool,
		step_budget_ms: float | None = None) -> dict:
	world = f"{WORLDS}/{game}"
	place_item = PLACE_ITEMS.get(game, "mapgen_stone")

	def shot(name: str) -> None:
		if screenshots:
			page.screenshot(path=str(screenshots / f"{name}.png"))

	# Steps 2-4: the page starts, hydrates, and leaves the browser usable.
	page.goto(url, wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	prelaunch = page.evaluate("""() => ({
		crossOriginIsolated,
		persistence: Module.luantiPersistence.getState(),
		launcher: Module.luantiLauncher.getState(),
		buttonDisabled: document.getElementById("luanti-play-button").disabled,
		game: document.getElementById("luanti-game").value
	})""")
	assert prelaunch["crossOriginIsolated"], prelaunch
	assert prelaunch["persistence"]["state"] == "ready", prelaunch
	assert not prelaunch["persistence"]["fatal"], prelaunch
	assert prelaunch["launcher"]["runtimeReady"], prelaunch
	assert not prelaunch["launcher"]["started"], prelaunch
	assert not prelaunch["buttonDisabled"], prelaunch
	assert prelaunch["game"] == game, prelaunch
	shot("01-launcher")

	# The engine reads its configuration once, at startup, so seed the file
	# and reload before the world exists.
	page.evaluate("text => FS.writeFile('%s', text)" % CONFIG, CONFIG_TEXT)
	sync_filesystem(page)
	page.reload(wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	seeded = page.evaluate(
		"FS.readFile('%s', {encoding: 'utf8'})" % CONFIG)
	assert seeded == CONFIG_TEXT, seeded

	# Steps 5-6: create and enter the world, then interact with it.
	page.evaluate("""() => {
		window.luantiTicks = 0;
		window.luantiTicker = setInterval(() => window.luantiTicks++, 20);
	}""")
	page.click("#luanti-play-button")
	wait_for_world(page, console)
	ticks = page.evaluate("window.luantiTicks")
	if force_slow_scale:
		page.evaluate("""() => {
			const perf = Module.luantiPerf, summary = perf.summary;
			perf.summary = function(opts) {
				const result = summary(opts);
				if (opts && opts.seconds === 1)
					result.frameMs.p95 = 1000;
				return result;
			};
		}""")
		page.wait_for_function("Module._luanti_get_render_scale() >= 2", timeout=30_000)
	page.wait_for_timeout(6000)
	if scale or force_slow_scale:
		if not force_slow_scale:
			page.wait_for_function(
				"scale => Module._luanti_get_render_scale() === Number(scale)",
				arg=scale, timeout=30_000)
		canvas = page.evaluate("""() => {
			const c = Module.canvas, rect = c.getBoundingClientRect();
			return {width: c.width, height: c.height, cssWidth: rect.width, cssHeight: rect.height};
		}""")
		assert canvas["width"] == round(canvas["cssWidth"]), canvas
		assert canvas["height"] == round(canvas["cssHeight"]), canvas
	shot("02-world")
	grab_pointer(page)
	send_chat(page, console, "/clearinv", "clears singleplayer's inventory")
	send_chat(page, console, f"/giveme {place_item} 40")
	dig_item = DIG_ITEMS.get(game)
	if dig_item:
		send_chat(page, console, f"/giveme {dig_item}")
	placed = place_nodes(page, console)
	dug = dig_nodes(page, console)
	shot("03-interaction")
	# Singleplayer never touches the proxy transport (main() also checks that
	# the page opened no WebSocket at all).
	network = page.evaluate("Module.luantiNetwork.getState()")
	assert network["state"] == "disabled" and network["sentPackets"] == 0, network

	# The record is per page load: read it while this session's world load and
	# first minutes are still in the ring, before the reload below starts a new one.
	stalls = read_stalls(page)
	print(f"stalls since the first frame: server step {stalls['serverStepMs']:.1f} ms, "
		f"worst stall {stalls['worstStall']['ms']:.1f} ms "
		f"({stalls['worstStall']['kind']}), over {stalls['frames']} frames")
	if step_budget_ms is not None:
		assert stalls["frames"] > 0, "the perf ring recorded no frames"
		assert stalls["serverStepMs"] <= step_budget_ms, (
			f"a server step took {stalls['serverStepMs']:.1f} ms; "
			f"the budget is {step_budget_ms} ms", stalls)

	# Step 7: the same world comes back after a hard reload.
	if databases_on_opfs(page):
		# OPFS is written in place while the world runs, so there is no copy
		# to compare a live database with. Let the interaction be saved,
		# reload, and check that the databases are whole and that loading
		# the page again leaves them byte-identical; test_opfs_world_browser.py
		# checks that placed nodes come back.
		wait_for_saves(page, f"{world}/map.sqlite")
		before = {"mapBytes": file_size(page, f"{world}/map.sqlite"),
			"config": digest(page, CONFIG)}
		page.reload(wait_until="domcontentloaded", timeout=120_000)
		wait_for_launcher(page)
		wait_until_closed(page, world)
		after = {name: digest(page, f"{world}/{name}") for name in ("map.sqlite", "players.sqlite")}
		assert file_size(page, f"{world}/map.sqlite") >= before["mapBytes"], before
		for name in ("map.sqlite", "players.sqlite"):
			header = page.evaluate("""async path => {
				const read = %s;
				const bytes = await read(path);
				return bytes ? new TextDecoder().decode(bytes.subarray(0, 15)) : null;
			}""" % READ_WORLD_FILE, f"{world}/{name}")
			assert header == "SQLite format 3", (name, header)
		assert digest(page, CONFIG) == before["config"]
		page.reload(wait_until="domcontentloaded", timeout=120_000)
		wait_for_launcher(page)
		again = {name: digest(page, f"{world}/{name}") for name in ("map.sqlite", "players.sqlite")}
		assert again == after, {"first load": after, "second load": again}
		before["map"] = after["map.sqlite"]
	else:
		sync_filesystem(page)
		before = {
			"map": digest(page, f"{world}/map.sqlite"),
			"players": digest(page, f"{world}/players.sqlite"),
			"config": digest(page, CONFIG)
		}
		page.reload(wait_until="domcontentloaded", timeout=120_000)
		wait_for_launcher(page)
		after = {
			"map": digest(page, f"{world}/map.sqlite"),
			"players": digest(page, f"{world}/players.sqlite"),
			"config": digest(page, CONFIG)
		}
		assert before == after, {"before": before, "after": after}
	page.click("#luanti-play-button")
	wait_for_world(page, console)
	shot("04-reloaded-world")

	assert ticks >= 20, f"browser main thread stalled during load: {ticks} ticks"
	assert dug >= DIG_TARGET, f"dug {dug} of {DIG_TARGET} nodes"
	# Placing is a documented gate failure (#32): the engine never acts on the
	# right mouse button in the browser client. Keep measuring it so the day it
	# works is visible, and pass --require-place once it is fixed.
	if require_place:
		assert placed >= PLACE_TARGET, f"placed {placed} of {PLACE_TARGET} nodes"
	webgl = page.evaluate("Module.luantiWebGLInfo") or {}
	return {"ticks": ticks, "placed": placed, "dug": dug, "world": before,
		"stalls": stalls, "render": webgl.get("render"), "webgl": webgl.get("version")}


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--browser", default=shutil.which("google-chrome"),
		help="browser executable Playwright should drive")
	parser.add_argument("--engine", default="chromium",
		choices=("chromium", "firefox"),
		help="Playwright browser engine for the given executable")
	parser.add_argument("--build", default="build-wasm")
	parser.add_argument("--game", default=DEFAULT_GAME,
		help="game id to create the world in (default: %(default)s)")
	parser.add_argument("--render", choices=("proxy", "offscreen", "auto"),
		help="render mode (?render=); default: the build default")
	parser.add_argument("--webgl", type=int, choices=(1, 2),
		help="use only this WebGL version (?webgl=); default: 2, then 1")
	parser.add_argument("--scale", choices=("1", "2", "4"),
		help="pin world undersampling while exercising place and dig")
	parser.add_argument("--force-slow-scale", action="store_true",
		help="force slow frame statistics to exercise automatic scaling and digging")
	parser.add_argument("--screenshot-dir")
	parser.add_argument("--headed", action="store_true")
	parser.add_argument("--require-place", action="store_true",
		help="fail when fewer than %d nodes can be placed (see the known gate "
			"failures in doc/compiling/wasm.md)" % PLACE_TARGET)
	parser.add_argument("--step-budget-ms", type=float,
		help="fail when a server step took longer than this (the stall record is "
			"always printed; the budget is 50 ms, see wasm_porting.md, \"Server step "
			"budget\", for why it is not on by default yet)")
	args = parser.parse_args()
	if args.force_slow_scale and args.scale:
		parser.error("--force-slow-scale cannot be combined with --scale")
	if not args.browser:
		parser.error("no browser executable was found; pass --browser")

	repo = Path(__file__).resolve().parents[2]
	output = (repo / args.build / "bin").resolve()
	if not (output / "luanti.html").exists():
		parser.error(f"generated client not found under {output}")
	screenshots = None
	if args.screenshot_dir:
		screenshots = Path(args.screenshot_dir)
		screenshots.mkdir(parents=True, exist_ok=True)

	console: list[str] = []
	page_errors: list[str] = []
	websockets: list[str] = []
	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		thread = threading.Thread(target=server.serve_forever, daemon=True)
		thread.start()
		try:
			with sync_playwright() as playwright:
				engine = getattr(playwright, args.engine)
				launch: dict[str, object] = {
					"headless": not args.headed,
					"executable_path": args.browser
				}
				if args.engine == "chromium":
					launch["args"] = ["--no-sandbox", "--use-gl=angle",
						"--use-angle=swiftshader"]
				browser = engine.launch(**launch)
				page = browser.new_context(
					viewport={"width": 1280, "height": 720}).new_page()
				page.on("console", lambda message: console.append(message.text))
				page.on("pageerror", lambda error: page_errors.append(
					format_page_error(error)))
				# Fires for every WebSocket the page opens, across reloads.
				page.on("websocket", lambda socket: websockets.append(socket.url))
				url = (f"http://127.0.0.1:{server.server_address[1]}/luanti.html"
					f"?game={args.game}&view=60"
					+ (f"&render={args.render}" if args.render else "")
					+ (f"&webgl={args.webgl}" if args.webgl else "")
					+ (f"&scale={args.scale}" if args.scale else ""))
				try:
					result = run(page, url, console, screenshots,
						args.require_place, args.game, args.scale, args.force_slow_scale,
						args.step_budget_ms)
				except BaseException:
					print("console tail at failure:\n" + "\n".join(
						line[:200] for line in console[-40:]))
					raise
				finally:
					tail = "\n".join(line[:160] for line in console[-20:])
					browser.close()
		finally:
			server.shutdown()

	assert not page_errors, {"pageErrors": page_errors, "console": console[-30:]}
	check_draws(console)
	assert not args.render or args.render == "auto" or result["render"] == args.render, result
	assert not args.webgl or result["webgl"] == args.webgl, result
	assert not websockets, f"singleplayer opened WebSocket(s): {websockets}"
	print(f"first playable smoke passed on {args.engine} "
		f"in {args.game} ({result.get('render', '?')} render, "
		f"WebGL{result.get('webgl', '?')}): {result}")
	if not result["placed"]:
		print("note: no node could be placed; see issue #32 and "
			"docs/wasm-issues/06-first-playable-gate-results.md")
	print(f"console tail:\n{tail}")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
