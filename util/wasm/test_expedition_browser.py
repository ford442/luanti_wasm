#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Expeditions in the browser: discover, complete, reload.

A new luanti_web world; travel to the mirror hall (a discovery), stand before
the crystal skull (an objective), light the lighthouse with the starting tool
in hand (a second one, which unlocks the first trail), reload the page, and
find it all in the journal again. The journal is read back as chat lines
(`/journal list`), and with --screenshot-dir the discovery title and the atlas
are photographed.

    python3 util/wasm/test_expedition_browser.py --browser "$(command -v google-chrome)"
"""

from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import threading

from playwright.sync_api import Page, sync_playwright

from gl_console import check_draws
from serve import create_server
from test_first_playable import (CONFIG, WORLDS, format_page_error, grab_pointer,
	look, send_chat, sync_filesystem, wait_for_launcher, wait_for_saves, wait_for_world)

# default_privs applies when the world's player record is created, and
# /teleport needs its privilege.
CONFIG_TEXT = (
	"# written by util/wasm/test_expedition_browser.py\n"
	"default_privs = interact, shout, give, settime, fly, fast, teleport\n"
)
# The mirror hall's spot before the skull: lw_maps' origin (100, 5, 27) plus
# the objective's map-local (13, 4, 15), mods/lw_expedition/objectives.lua.
SKULL = "113,9,42"
# On top of the lighthouse lamp: lighthouse_tide's (-66, 5, -80) plus (8, 20, 8).
LAMP = "-58,26,-72"
# A position no objective or map is at, on the plaza.
HUB = "0,10,-14"


def chat_lines(page: Page) -> list[str]:
	return page.evaluate("Module.luantiChatLog || []")


def wait_for_chat(page: Page, needle: str, timeout_ms: int = 120_000) -> None:
	page.wait_for_function(
		"needle => (Module.luantiChatLog || []).some(line => line.includes(needle))",
		arg=needle, timeout=timeout_ms)


def run(page: Page, url: str, console: list[str], screenshots: Path | None) -> None:
	def shot(name: str) -> None:
		if screenshots:
			page.screenshot(path=str(screenshots / f"{name}.png"))

	page.goto(url, wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	page.evaluate("text => FS.writeFile('%s', text)" % CONFIG, CONFIG_TEXT)
	sync_filesystem(page)
	page.reload(wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	page.click("#luanti-play-button")
	wait_for_world(page, console)
	grab_pointer(page)

	# Discovery: arriving, by any road, writes the map into the journal.
	send_chat(page, console, "/maps mirror_hall", "Travelling to Mirror hall")
	wait_for_chat(page, "Discovered Mirror hall")
	page.wait_for_timeout(1000)
	shot("01-discovered")

	# One objective: stand before the crystal skull.
	send_chat(page, console, f"/teleport {SKULL}", "Teleporting")
	wait_for_chat(page, "Objective complete: Find the crystal skull")
	shot("02-objective")

	# A punch, with whatever the starter kit put in hand: straight down.
	send_chat(page, console, f"/teleport {LAMP}", "Teleporting")
	wait_for_chat(page, "Discovered Lighthouse tide")
	page.wait_for_timeout(5000)
	grab_pointer(page)
	look(page, 0, 2000)
	page.mouse.down()
	page.wait_for_timeout(300)
	page.mouse.up()
	wait_for_chat(page, "Objective complete: Light the lighthouse")
	wait_for_chat(page, "Reward unlocked: Gold dust trail")
	look(page, 0, -450)
	shot("03-lighthouse")

	# The formspec says nothing in chat, so it is only photographed.
	page.keyboard.press("t")
	page.wait_for_timeout(1500)
	page.keyboard.type("/journal", delay=60)
	page.keyboard.press("Enter")
	page.wait_for_timeout(4000)
	shot("04-journal")
	page.keyboard.press("Escape")
	page.wait_for_timeout(1000)

	# Back on the plaza, so the reloaded world does not discover anything anew.
	send_chat(page, console, f"/teleport {HUB}", "Teleporting")
	wait_for_saves(page, f"{WORLDS}/luanti_web/players.sqlite")
	page.reload(wait_until="domcontentloaded", timeout=120_000)
	wait_for_launcher(page)
	page.click("#luanti-play-button")
	wait_for_world(page, console)
	grab_pointer(page)

	send_chat(page, console, "/journal list", "Completed (")
	wait_for_chat(page, "Completed (2/")
	journal = "\n".join(chat_lines(page))
	assert "Mirror hall" in journal, journal
	assert "Find the crystal skull" in journal, journal
	assert "Light the lighthouse" in journal, journal
	assert "Discovered Mirror hall" not in journal, "the map was discovered twice"


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--browser", default=shutil.which("google-chrome"),
		help="browser executable Playwright should drive")
	parser.add_argument("--build", default="build-wasm")
	parser.add_argument("--screenshot-dir")
	args = parser.parse_args()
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
	with create_server(output, "127.0.0.1", 0, quiet=True) as server:
		thread = threading.Thread(target=server.serve_forever, daemon=True)
		thread.start()
		try:
			with sync_playwright() as playwright:
				browser = playwright.chromium.launch(
					executable_path=args.browser,
					args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader"])
				page = browser.new_context(
					viewport={"width": 1280, "height": 720}).new_page()
				page.on("console", lambda message: console.append(message.text))
				page.on("pageerror", lambda error: page_errors.append(
					format_page_error(error)))
				url = (f"http://127.0.0.1:{server.server_address[1]}/luanti.html"
					"?game=luanti_web&view=60")
				try:
					run(page, url, console, screenshots)
				except BaseException:
					print("console tail at failure:\n" + "\n".join(
						line[:200] for line in console[-40:]))
					if screenshots:
						page.screenshot(path=str(screenshots / "failure.png"))
					raise
				finally:
					browser.close()
		finally:
			server.shutdown()

	assert not page_errors, {"pageErrors": page_errors, "console": console[-30:]}
	check_draws(console)
	print("expedition browser check passed: discovery, objective and journal "
		"survive a reload")
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
