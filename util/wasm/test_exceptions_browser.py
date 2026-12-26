#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Exceptions and longjmp on every engine thread, in a real browser.

The web build has two exception models (-DWASM_EXCEPTIONS=js|native,
wasm_porting.md "Exception model"). A library built for the other one, or a
file compiled without either, shows up only when something is thrown, so this
throws from each place that matters. A devtest world with a test-only mod:

  caught  pcall, coroutines, a C++ exception under the Lua API and unwinding
          through Lua's C library functions, while mods load (application
          thread), on join (server thread), in an async job (async worker) and
          in the mapgen environment (emerge thread); a broken PNG and a broken
          JPEG (libpng and libjpeg leave through longjmp); very large HUD text
          (Freetype's rasterizer does too). Then a mod file with a syntax error
          is loaded in the running world, which must stop it with the reason.
  load    a syntax error in a mod stops the world while it loads (ModError).
  async   an uncaught error in an async job stops the server.
  mapgen  an uncaught error on the emerge thread stops the server.

Every stopped world must say why in the page, and the engine must not abort.
DatabaseException (a world another tab holds) is step 3 of
test_opfs_world_browser.py.

Run after a WASM build:

  python3 util/wasm/test_exceptions_browser.py --browser "$(command -v google-chrome)"
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import threading
import time

from playwright.sync_api import BrowserContext, Page, sync_playwright

from gl_console import check_draws
from serve import create_server
from test_first_playable import (WORLDS, format_page_error, send_chat, wait_for_launcher,
	wait_for_world)

GAME = "devtest"
MOD_DIR = f"{WORLDS}/{GAME}/worldmods/exc_probe"

# Runs in the main, async and mapgen environments.
CHECKS_LUA = r"""
local function report(name, ok, detail)
	core.log("action", "[exc_probe] " .. name ..
		(ok and " ok" or " FAIL " .. tostring(detail)))
end

function exc_probe_checks(where)
	local ok, err = pcall(error, "plain")
	report(where .. ".error", not ok and tostring(err):find("plain"), err)

	ok, err = pcall(error, {code = 7})
	report(where .. ".table", not ok and type(err) == "table" and err.code == 7, err)

	ok, err = pcall(function()
		local inner_ok, inner = pcall(error, "inner", 0)
		assert(not inner_ok)
		error("outer after " .. inner, 0)
	end)
	report(where .. ".nested", not ok and err == "outer after inner", err)

	local co = coroutine.create(function()
		coroutine.yield()
		error("in coroutine")
	end)
	assert(coroutine.resume(co))
	ok, err = coroutine.resume(co)
	report(where .. ".coroutine", not ok and tostring(err):find("in coroutine"), err)

	-- A C++ exception (SerializationError) thrown below the Lua API.
	ok, err = pcall(core.decompress, "this is not zstd data", "zstd")
	report(where .. ".cpp_exception", not ok, err)

	-- Unwinding through the C++ frames of Lua's own library functions.
	ok, err = pcall(table.sort, {3, 2, 1}, function() error("in sort") end)
	report(where .. ".sort", not ok and tostring(err):find("in sort"), err)
	ok, err = pcall(string.gsub, "abc", "%a", function() error("in gsub") end)
	report(where .. ".gsub", not ok and tostring(err):find("in gsub"), err)

	-- Many in a row: nothing of one unwind may be left for the next.
	local caught = 0
	for i = 1, 2000 do
		if not pcall(error, i) then
			caught = caught + 1
		end
	end
	report(where .. ".repeat", caught == 2000, caught)
end
"""

CAUGHT_LUA = r"""
local path = core.get_modpath(core.get_current_modname())
dofile(path .. "/checks.lua")
exc_probe_checks("load")

core.register_async_dofile(path .. "/checks.lua")
core.register_mapgen_script(path .. "/checks.lua")
core.register_mapgen_script(path .. "/mapgen.lua")

core.register_on_joinplayer(function(player)
	exc_probe_checks("server")
	core.handle_async(function()
		exc_probe_checks("async")
		return true
	end, function(done)
		core.log("action", "[exc_probe] async.returned " .. (done and "ok" or "FAIL"))
	end)
	-- 30 times the font size: more cells than Freetype's rasterizer pool
	-- holds, so it longjmps out and renders in bands.
	player:hud_add({
		type = "text", position = {x = 0.5, y = 0.5}, number = 0xffffff,
		text = "W@g", size = {x = 30, y = 30},
	})
end)

core.register_chatcommand("excbad", {
	func = function()
		dofile(path .. "/bad.lua")
		return true
	end,
})
"""

MAPGEN_LUA = r"""
local done = false
core.register_on_generated(function()
	if not done then
		done = true
		exc_probe_checks("mapgen")
	end
end)
"""

BAD_LUA = "local x = 1\nlocal y = = 2\n"
LOAD_LUA = "core.log('action', 'one')\nlocal x = = 2\n"

ASYNC_LUA = r"""
core.register_on_joinplayer(function()
	core.handle_async(function()
		error("boom on the async thread")
	end, function() end)
end)
"""

MAPGEN_FAIL_INIT = r"""
core.register_mapgen_script(core.get_modpath(core.get_current_modname()) .. "/mapgen.lua")
"""
MAPGEN_FAIL_LUA = r"""
core.register_on_generated(function()
	error("boom on the emerge thread")
end)
"""

# Enough of each format to be taken for it, then nothing the decoder can use.
BROKEN_PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00"
BROKEN_JPEG = b"\xff\xd8\xff\xc0\x00\x02" + bytes(16)

ENVIRONMENTS = ("load", "server", "async", "mapgen")
CHECKS = ("error", "table", "nested", "coroutine", "cpp_exception", "sort", "gsub", "repeat")


def write_mod(page: Page, files: dict[str, str | bytes]) -> None:
	entries = [(name, list(data if isinstance(data, bytes) else data.encode()))
		for name, data in {"mod.conf": "name = exc_probe\n", **files}.items()]
	page.evaluate("""([dir, entries]) => {
		for (const [name, bytes] of entries) {
			const path = dir + "/" + name;
			FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
			FS.writeFile(path, new Uint8Array(bytes));
		}
	}""", [MOD_DIR, entries])


def require_alive(console: list[str]) -> None:
	aborted = [line[:300] for line in console if "Aborted(" in line]
	assert not aborted, f"the engine aborted: {aborted}"


def wait_until(page: Page, console: list[str], condition, what: str, timeout_s: float = 180) -> None:
	deadline = time.monotonic() + timeout_s
	while not condition():
		require_alive(console)
		assert time.monotonic() < deadline, f"timed out waiting for {what}"
		page.wait_for_timeout(500)


def stopped_with(page: Page, console: list[str], *wanted: str) -> str:
	"""Wait for the world to stop with an error, and return what the page says."""
	page.wait_for_function("Module.luantiLauncher?.getState().phase === 'error'", timeout=300_000)
	said = page.inner_text("#luanti-loading-status")
	for text in wanted:
		assert text in said, f"the page does not mention {text!r}: {said[:600]!r}"
	# The page outlives the engine's error.
	page.wait_for_timeout(2000)
	require_alive(console)
	return " ".join(said.split())[:160]


def open_world(context: BrowserContext, url: str, console: list[str], errors: list[str],
		files: dict[str, str | bytes]) -> Page:
	page = context.new_page()
	page.on("console", lambda message: console.append(message.text))
	page.on("pageerror", lambda error: errors.append(format_page_error(error)))
	page.goto(url, wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	write_mod(page, files)
	page.click("#luanti-play-button")
	return page


def scenario_caught(context: BrowserContext, url: str, console: list[str], errors: list[str]) -> dict:
	page = open_world(context, url, console, errors, {
		"init.lua": CAUGHT_LUA, "checks.lua": CHECKS_LUA, "mapgen.lua": MAPGEN_LUA,
		"bad.lua": BAD_LUA,
		"textures/exc_probe_bad.png": BROKEN_PNG, "textures/exc_probe_bad.jpg": BROKEN_JPEG,
	})
	wait_for_world(page, console)

	def reported() -> set[str]:
		return {line.split("[exc_probe] ", 1)[1].split()[0]
			for line in console if "[exc_probe] " in line and " ok" in line}

	wanted = {f"{env}.{check}" for env in ENVIRONMENTS for check in CHECKS} | {"async.returned"}
	wait_until(page, console, lambda: wanted <= reported()
		or any("[exc_probe]" in line and " FAIL" in line for line in console),
		"every check to report")
	failed = [line[:300] for line in console if "[exc_probe]" in line and " FAIL" in line]
	assert not failed, failed
	assert wanted <= reported(), sorted(wanted - reported())

	# The image loaders said why and went on.
	for message in ("PNG fatal error for exc_probe_bad.png", "JPEG FATAL ERROR in exc_probe_bad.jpg"):
		assert any(message in line for line in console), f"no {message!r} in the console"

	# The large text is drawn for a while, and the world goes on.
	page.wait_for_timeout(3000)
	require_alive(console)
	assert page.evaluate("Module.luantiLauncher.getState().phase") == "playing"

	# A mod file with a syntax error, loaded in the running world.
	page.click("#canvas", position={"x": 640, "y": 360})
	send_chat(page, console, "/excbad", marker="bad.lua:2")
	said = stopped_with(page, console, "bad.lua:2")
	return {"checks": len(wanted), "stopped": said}


def scenario_stops(files: dict[str, str], *wanted: str):
	def scenario(context: BrowserContext, url: str, console: list[str], errors: list[str]) -> dict:
		page = open_world(context, url, console, errors, files)
		return {"stopped": stopped_with(page, console, *wanted)}
	return scenario


SCENARIOS = {
	"caught": scenario_caught,
	"load": scenario_stops({"init.lua": LOAD_LUA}, "init.lua:2"),
	"async": scenario_stops({"init.lua": ASYNC_LUA}, "boom on the async thread"),
	"mapgen": scenario_stops({"init.lua": MAPGEN_FAIL_INIT, "mapgen.lua": MAPGEN_FAIL_LUA},
		"boom on the emerge thread"),
}


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--browser", default=None, help="browser executable (default: Playwright's own Chromium)")
	parser.add_argument("--build", default="build-wasm")
	parser.add_argument("--scenario", action="append", choices=SCENARIOS, help="default: all of them")
	args = parser.parse_args()

	output = (Path(__file__).resolve().parents[2] / args.build / "bin").resolve()
	if not (output / "luanti.html").exists():
		parser.error(f"generated client not found under {output}")

	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		threading.Thread(target=server.serve_forever, daemon=True).start()
		url = f"http://127.0.0.1:{server.server_address[1]}/luanti.html?game={GAME}&view=40"
		try:
			with sync_playwright() as playwright:
				launch: dict = {"headless": True, "args": ["--no-sandbox", "--use-gl=angle",
					"--use-angle=swiftshader", "--enable-unsafe-swiftshader"]}
				if args.browser:
					launch["executable_path"] = args.browser
				browser = playwright.chromium.launch(**launch)
				for name in args.scenario or SCENARIOS:
					# Each has a browser profile, and so a world, of its own.
					context = browser.new_context(viewport={"width": 1280, "height": 720})
					console: list[str] = []
					errors: list[str] = []
					started = time.monotonic()
					try:
						result = SCENARIOS[name](context, url, console, errors)
						assert not errors, errors
						check_draws(console)
					except BaseException:
						print(f"scenario {name} failed; console tail:\n" +
							"\n".join(line[:300] for line in console[-40:]))
						print("page errors:", errors[:5])
						raise
					finally:
						context.close()
					print(f"exceptions {name}: passed in {time.monotonic() - started:.0f} s: "
						f"{json.dumps(result)}", flush=True)
				browser.close()
		finally:
			server.shutdown()
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
