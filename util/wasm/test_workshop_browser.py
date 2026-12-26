#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""The mod workshop (client/web/workshop/) in a real browser.

  node    a mod from the "New node" template: Run, place its node in the world,
          reload the page, and find both the mod and the node again. Then Run
          with the world already open, which restarts it and keeps the editor.
  error   a syntax error stops the world, shows at its line in the editor and
          leaves the page usable: fix it, Run again, and the world starts.
          A runtime error in a callback is reported the same way. So is a
          syntax error in a file a mod loads while the world is running.
  shared  ?mod=<url> shows the files first, stores the mod disabled, and runs it
          only after a second confirm. A hostile archive is refused. No engine
          needed beyond the launcher.
  cold    the page downloads nothing of the workshop until it is opened.
"""

from __future__ import annotations

import argparse
import io
import json
from pathlib import Path
import re
import threading
import time
from urllib.parse import quote, urlsplit
import zipfile

from playwright.sync_api import BrowserContext, Page, expect, sync_playwright

from gl_console import check_draws
from serve import create_server
from test_first_playable import (format_page_error, look, send_chat, wait_for_launcher, wait_for_saves,
	WORLDS)

MODS = "/home/web_user/.luanti/mods"
WORLD = "Workshop"
# Logs what is at a position on join. Test only; lives in the test's own world.
PROBE = """
core.register_on_joinplayer(function()
	local pos = core.string_to_pos("%s")
	core.emerge_area(pos, pos, function(_, _, remaining)
		if remaining == 0 then
			core.log("action", "[workshop_probe] found " .. core.get_node(pos).name)
		end
	end)
end)
"""


def open_page(context: BrowserContext, url: str) -> tuple[Page, list[str], list[str]]:
	console: list[str] = []
	errors: list[str] = []
	page = context.new_page()
	page.on("console", lambda message: console.append(message.text))
	page.on("pageerror", lambda error: errors.append(format_page_error(error)))
	page.goto(url, wait_until="domcontentloaded")
	wait_for_launcher(page)
	return page, console, errors


def wait_for_line(page: Page, console: list[str], start: int, pattern: str, timeout_s: float = 120) -> re.Match:
	deadline = time.monotonic() + timeout_s
	while time.monotonic() < deadline:
		for line in console[start:]:
			match = re.search(pattern, line)
			if match:
				return match
		page.wait_for_timeout(250)
	raise AssertionError(f"no console line matched {pattern!r}")


def create_mod(page: Page, name: str, template: str) -> None:
	page.click("#luanti-workshop-new")
	page.fill("#luanti-workshop-new-name", name)
	page.check(f'.workshop-gallery input[value="{template}"]')
	page.click("#luanti-dialog button.primary-button, #luanti-dialog button[type=submit]")
	expect(page.locator("#luanti-workshop-mod")).to_have_value(name)


def type_code(page: Page, code: str) -> None:
	"""Replace the open file with `code`, as a paste would."""
	page.click(".workshop-editor .cm-content")
	page.keyboard.press("ControlOrMeta+a")
	page.keyboard.insert_text(code)


def read(page: Page, path: str) -> str:
	return page.evaluate("path => FS.readFile(path, {encoding: 'utf8'})", path)


def run_mod(page: Page, console: list[str], reloads: bool = False) -> int:
	"""Click Run and wait until the world is playing; returns where its log starts."""
	start = len(console)
	if reloads:
		with page.expect_navigation(timeout=60_000, wait_until="domcontentloaded"):
			page.click("#luanti-workshop-run")
	else:
		page.click("#luanti-workshop-run")
	page.wait_for_function("Module.luantiLauncher?.getState().phase === 'playing'", timeout=240_000)
	wait_for_line(page, console, start, "World ready; entering game loop")
	return start


def scenario_node(context: BrowserContext, base: str, shots: Path | None) -> dict:
	page, console, errors = open_page(context, base)
	page.click("#luanti-workshop-button")
	create_mod(page, "glow", "node")
	expect(page.locator(".cm-content")).to_contain_text("glow:block")

	# Completion comes from lua-api.json.
	page.click(".cm-content")
	page.keyboard.press("ControlOrMeta+End")
	page.keyboard.type("\ncore.register_craf")
	expect(page.locator(".cm-tooltip-autocomplete")).to_contain_text("register_craft")
	page.keyboard.press("Escape")
	page.keyboard.press("ControlOrMeta+z")
	page.keyboard.type("\n-- typed in the workshop")
	page.wait_for_timeout(500)
	expect(page.locator(".cm-tooltip-autocomplete")).to_have_count(0)  # not in a comment
	if shots:
		page.screenshot(path=shots / "workshop.png")

	expect(page.locator("#luanti-workshop-world")).to_have_value("")
	run_mod(page, console)
	expect(page.locator("#luanti-workshop-world")).to_have_value(WORLD)
	assert "load_mod_glow = true" in read(page, f"{WORLDS}/{WORLD}/world.mt")
	# The game does not take the pointer from the editor, nor its key presses.
	assert page.evaluate("document.pointerLockElement === null"), "the game captured the pointer"
	page.click(".cm-content")
	page.keyboard.press("ControlOrMeta+End")
	page.keyboard.type(" too")

	page.click("#canvas", position={"x": 300, "y": 300})
	page.wait_for_function("document.pointerLockElement === Module.canvas", timeout=30_000)
	send_chat(page, console, "/clearinv", marker="clears singleplayer")
	send_chat(page, console, "/giveme glow:block 20")
	expect(page.locator("#luanti-workshop-chat")).to_contain_text("glow:block")
	page.keyboard.press("1")
	page.wait_for_timeout(800)
	# Straight down, then up until the crosshair leaves the player's own feet.
	look(page, 0, 900)
	look(page, 0, -200)
	placed = None
	start = len(console)
	for attempt in range(48):
		page.mouse.down(button="right")
		page.wait_for_timeout(200)
		page.mouse.up(button="right")
		page.wait_for_timeout(500)
		placed = next((found for line in console[start:]
			if (found := re.search(r"places node glow:block at (\(.*?\))", line))), None)
		if placed:
			break
		if attempt % 8 == 7:
			look(page, 100, -30)
	assert placed, "the mod's node was never placed"
	position = placed.group(1)
	if shots:
		page.screenshot(path=shots / "workshop-docked.png")

	# Run again with the world open: it is saved, the tab restarts it, and the
	# editor comes back as it was. The probe says whether the node was saved.
	page.evaluate("""([dir, lua]) => {
		FS.mkdirTree(dir);
		FS.writeFile(dir + "/init.lua", lua);
		FS.writeFile(dir + "/mod.conf", "name = workshop_probe\\n");
	}""", [f"{WORLDS}/{WORLD}/worldmods/workshop_probe", PROBE % position])
	page.keyboard.press("Escape")
	page.evaluate("document.exitPointerLock()")
	started = run_mod(page, console, reloads=True)
	found = wait_for_line(page, console, started, r"\[workshop_probe\] found (\S+)").group(1)
	assert found == "glow:block", f"after Run the node at {position} is {found}"
	expect(page.locator("#luanti-workshop")).to_be_visible()
	expect(page.locator("#luanti-workshop-mod")).to_have_value("glow")
	assert read(page, f"{MODS}/glow/init.lua").rstrip().endswith("-- typed in the workshop too")
	wait_for_saves(page, f"{WORLDS}/{WORLD}/map.sqlite")

	# The acceptance step: a plain page reload, then Play from the launcher.
	page.reload(wait_until="domcontentloaded")
	wait_for_launcher(page)
	assert page.evaluate("Module.luantiLauncher.getState().phase") != "playing"
	expect(page.locator("#luanti-workshop-mod")).to_have_value("glow")
	page.click("#luanti-workshop-close")
	page.wait_for_function("!document.getElementById('luanti-play-button').disabled")
	started = len(console)
	page.locator("#luanti-world-list").get_by_text(WORLD, exact=True).first.click()
	page.click("#luanti-play-button")
	found = wait_for_line(page, console, started, r"\[workshop_probe\] found (\S+)", 240).group(1)
	assert found == "glow:block", f"after a reload the node at {position} is {found}"
	assert not errors, errors
	page.close()
	return {"placed": position, "after reload": found}


def scenario_error(context: BrowserContext, base: str, shots: Path | None) -> dict:
	page, console, errors = open_page(context, base)
	page.click("#luanti-workshop-button")
	create_mod(page, "broken", "command")
	type_code(page, 'core.log("action", "one")\n\nlocal x = = 2\n')
	page.click("#luanti-workshop-run")
	problems = page.locator("#luanti-workshop-problems")
	expect(problems).to_contain_text("broken/init.lua:3", timeout=240_000)
	expect(problems).to_contain_text("unexpected symbol near '='")
	marked = page.locator(".cm-lintRange-error")
	expect(marked.first).to_be_visible()
	assert "= = 2" in page.evaluate("""() => document.querySelector(".cm-lintRange-error").closest(".cm-line").textContent""")
	if shots:
		page.screenshot(path=shots / "workshop-error.png")
	page.wait_for_function("Module.luantiLauncher.getState().phase === 'error'", timeout=60_000)

	# The page lives on: fix it and Run again.
	code = ('core.log("action", "[broken] loaded")\n'
		'core.register_chatcommand("boom", {\n'
		"	func = function(name)\n"
		"		local nothing\n"
		"		return true, nothing.field\n"
		"	end,\n"
		"})\n")
	type_code(page, code)
	started = run_mod(page, console, reloads=True)
	wait_for_line(page, console, started, r"\[broken\] loaded")
	assert read(page, f"{MODS}/broken/init.lua") == code
	expect(page.locator("#luanti-workshop-problems-tab")).to_have_text("Problems")

	# A runtime error, in a callback the engine's builtin calls.
	page.click("#canvas", position={"x": 300, "y": 300})
	page.keyboard.press("t")
	for _ in range(6):
		page.wait_for_timeout(1500)
		page.keyboard.type("/boom", delay=60)
		page.keyboard.press("Enter")
		page.wait_for_timeout(3000)
		if page.evaluate("(Module.luantiLuaErrors || []).length"):
			break
		page.keyboard.press("t")
	expect(problems).to_contain_text("broken/init.lua:5", timeout=60_000)
	reported = page.evaluate("Module.luantiLuaErrors[0]")
	assert reported["line"] == 5 and reported["file"].endswith("broken/init.lua"), reported

	# A syntax error met while the world runs: the parser raises it inside
	# the server thread's callback, not while the mods are loading.
	code = ('local late = core.get_worldpath() .. "/late.lua"\n'
		'core.safe_file_write(late, "local y = = 3")\n'
		"core.after(2, function()\n"
		"	dofile(late)\n"
		"end)\n")
	type_code(page, code)
	run_mod(page, console, reloads=True)
	expect(problems).to_contain_text("late.lua:1", timeout=60_000)
	expect(problems).to_contain_text("unexpected symbol near '='")
	page.wait_for_function("Module.luantiLauncher.getState().phase === 'error'", timeout=60_000)
	assert not errors, errors
	page.close()
	return {"syntax error line": 3, "runtime error": {key: reported[key] for key in ("mod", "file", "line")},
		"syntax error in a running world": "late.lua:1"}


def archive(files: dict[str, str]) -> bytes:
	buffer = io.BytesIO()
	with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as out:
		for name, text in files.items():
			out.writestr(name, text)
	return buffer.getvalue()


def scenario_shared(context: BrowserContext, base: str, shots: Path | None) -> dict:
	served = {
		"/shared/gift.zip": archive({"gift/init.lua": "-- hello\n", "gift/mod.conf": "name = gift\n",
			"gift/textures/a.png": "png"}),
		"/shared/evil.zip": archive({"evil/init.lua": "", "evil/../../../minetest.conf": "x = 1\n"}),
	}
	context.route(lambda url: urlsplit(url).path in served, lambda route: route.fulfill(
		status=200, content_type="application/zip", body=served[urlsplit(route.request.url).path]))
	origin = base.rsplit("/", 1)[0]
	dialog_ = "#luanti-dialog"

	page, _, errors = open_page(context, base + "?autostart=1&mod=" + quote(origin + "/shared/gift.zip", safe=""))
	dialog = page.locator(dialog_)
	expect(dialog).to_contain_text("gift")
	for name in ("init.lua", "mod.conf", "textures/a.png"):
		expect(dialog).to_contain_text(name)
	expect(dialog).to_contain_text("127.0.0.1")
	assert not page.evaluate("dir => FS.analyzePath(dir).exists", f"{MODS}/gift"), "stored before the confirm"
	assert not page.evaluate("Module.luantiLauncher.getState().started"), "autostart ran under a shared mod"
	if shots:
		page.screenshot(path=shots / "workshop-shared.png")
	dialog.get_by_role("button", name="Add mod").click()
	expect(page.locator("#luanti-workshop-mod")).to_have_value("gift")
	assert "mod=" not in page.url, page.url
	assert not page.evaluate("dir => FS.analyzePath(dir).exists", f"{MODS}/gift"), "the engine can see an unapproved mod"
	assert "hello" in read(page, f"{MODS}-pending/gift/init.lua")

	# Run asks again, with the files, and "no" leaves everything alone.
	page.click("#luanti-workshop-run")
	expect(dialog).to_contain_text("Run gift?")
	expect(dialog).to_contain_text("init.lua")
	dialog.get_by_role("button", name="Cancel").click()
	page.wait_for_timeout(500)
	assert not page.evaluate("Module.luantiLauncher.getState().started")
	assert page.evaluate("dir => FS.readdir(dir).length", WORLDS) == 2, "a world was made for a refused mod"
	page.close()

	page, _, more = open_page(context, base + "?mod=" + quote(origin + "/shared/evil.zip", safe=""))
	expect(page.locator("#luanti-workshop-status")).to_contain_text("Could not open the shared mod")
	expect(page.locator(dialog_)).to_be_hidden()
	refusal = page.locator("#luanti-workshop-status").inner_text()
	page.close()
	assert not errors + more, errors + more
	return {"refused": refusal}


def scenario_cold(context: BrowserContext, base: str, shots: Path | None) -> dict:
	requests: list[str] = []
	context.on("request", lambda request: requests.append(urlsplit(request.url).path))
	page, _, errors = open_page(context, base)
	page.wait_for_timeout(3000)
	early = [path for path in requests if "/workshop/" in path]
	assert not early, f"fetched before the workshop was opened: {early}"
	page.click("#luanti-workshop-button")
	expect(page.locator("#luanti-workshop")).to_be_visible()
	page.wait_for_function("performance.getEntriesByType('resource').some(e => e.name.endsWith('lua-api.json'))")
	assert not errors, errors
	page.close()
	return {"fetched on opening": len({path for path in requests if "/workshop/" in path})}


SCENARIOS = {"cold": scenario_cold, "shared": scenario_shared, "error": scenario_error, "node": scenario_node}


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--browser", default=None, help="browser executable (default: Playwright's own Chromium)")
	parser.add_argument("--build", default="build-wasm")
	parser.add_argument("--scenario", action="append", choices=SCENARIOS, help="default: all of them")
	parser.add_argument("--screenshots", type=Path, help="write screenshots into this directory")
	parser.add_argument("--headed", action="store_true")
	args = parser.parse_args()

	output = (Path(__file__).resolve().parents[2] / args.build / "bin").resolve()
	if not (output / "luanti.html").exists():
		parser.error(f"generated client not found under {output}")
	if args.screenshots:
		args.screenshots.mkdir(parents=True, exist_ok=True)

	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		threading.Thread(target=server.serve_forever, daemon=True).start()
		base = f"http://127.0.0.1:{server.server_address[1]}/luanti.html"
		try:
			with sync_playwright() as playwright:
				launch: dict = {"headless": not args.headed, "args": ["--no-sandbox", "--use-gl=angle",
					"--use-angle=swiftshader", "--enable-unsafe-swiftshader"]}
				if args.browser:
					launch["executable_path"] = args.browser
				browser = playwright.chromium.launch(**launch)
				for name in args.scenario or SCENARIOS:
					# Each has a browser profile of its own.
					context = browser.new_context(viewport={"width": 1280, "height": 720})
					console: list[str] = []
					context.on("console", lambda message, log=console: log.append(message.text))
					started = time.monotonic()
					try:
						result = SCENARIOS[name](context, base, args.screenshots)
						check_draws(console)
					except BaseException:
						print(f"scenario {name} failed; console tail:\n" +
							"\n".join(line[:300] for line in console[-40:]))
						if args.screenshots and context.pages:
							context.pages[-1].screenshot(path=args.screenshots / f"failed-{name}.png")
						raise
					finally:
						context.close()
					print(f"workshop {name}: passed in {time.monotonic() - started:.0f} s: {json.dumps(result)}", flush=True)
				browser.close()
		finally:
			server.shutdown()
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
