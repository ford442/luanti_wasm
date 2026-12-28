#!/usr/bin/env python3
# Luanti
# SPDX-License-Identifier: LGPL-2.1-or-later
# Copyright (C) 2026 The Luanti Contributors
"""Installing games and mods from ContentDB ("Get more games") in a real browser.

ContentDB, its CDN and the packages are stand-ins (fake_contentdb.mjs); the relay
between them and the page is the real one (util/wasm/proxy/contentdb.mjs).

  install   a game: details first, then installed, played, played again after a
            reload and once more offline, and removed. In between a mod with a
            dependency is installed and turned on in the world; it reports that
            it runs in Luanti's ordinary Lua sandbox.
  refusals  path traversal, an oversized package, a download that is cut off, a
            missing dependency and a full disk (the browser's own quota): each is
            explained and leaves the installed packages as they were.
  norelay   no relay, or one switched off: the panel says why, offers no install,
            and the launcher still starts the bundled games. A visit downloads
            nothing of the panel until it is opened.
"""

from __future__ import annotations

import argparse
import contextlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time
from typing import Iterator
from urllib.parse import urlsplit

from playwright.sync_api import BrowserContext, Page, expect, sync_playwright

from gl_console import check_draws
from serve import create_server
from test_first_playable import wait_for_launcher, wait_for_saves, WORLDS
from test_workshop_browser import open_page, read, wait_for_line

HERE = Path(__file__).resolve().parent
WORLD = "tiny"  # The launcher names a game's first world after the game.
STORED = """() => new Promise((resolve, reject) => {
	const open = indexedDB.open("luanti-content", 1);
	open.onerror = () => reject(open.error);
	open.onsuccess = () => {
		const all = open.result.transaction("packages").objectStore("packages").getAll();
		all.onsuccess = () => { open.result.close(); resolve(all.result.map((entry) => entry.id + "@" + entry.release).sort()); };
	};
})"""


@contextlib.contextmanager
def contentdb(origin: str) -> Iterator[dict]:
	process = subprocess.Popen(["node", str(HERE / "fake_contentdb.mjs"), "--origin", origin],
		stdout=subprocess.PIPE, text=True)
	try:
		assert process.stdout
		line = process.stdout.readline()
		assert line, "fake_contentdb.mjs did not start (npm ci --prefix util/wasm/proxy?)"
		yield json.loads(line)
	finally:
		process.terminate()
		process.wait(timeout=10)


def configure(context: BrowserContext, api: str, relay: str) -> None:
	config = {"serverListUrl": "", "defaultProxy": "", "proxies": [], "contentdbUrl": api, "contentRelay": relay}
	context.add_init_script("Object.defineProperty(window, 'LUANTI_WEB_CONFIG', {value: "
		+ json.dumps(config) + ", writable: false})")


def browse(page: Page, tab: str) -> None:
	if not page.locator("#luanti-content").is_visible():
		page.click("#luanti-more-games")
	page.click(f"#luanti-content-tab-{tab}")
	expect(page.locator("#luanti-content-list")).to_have_attribute("aria-busy", "false")


def offer(page: Page, tab: str, package: str) -> None:
	"""Open a package's details and wait until they (or a refusal) are there."""
	browse(page, tab)
	page.click(f'#luanti-content button[data-package="{package}"]')
	expect(page.locator("#luanti-content-details dl, #luanti-content-details .form-error")).to_be_visible()


def start(page: Page, console: list[str]) -> int:
	begun = len(console)
	page.wait_for_function("!document.getElementById('luanti-play-button').disabled")
	page.click("#luanti-play-button")
	page.wait_for_function("['playing', 'error'].includes(Module.luantiLauncher.getState().phase)", timeout=180_000)
	assert page.evaluate("Module.luantiLauncher.getState().phase") == "playing", console[-15:]
	wait_for_line(page, console, begun, r"World ready; entering game loop")
	return begun


def reload(page: Page) -> None:
	page.reload(wait_until="domcontentloaded")
	wait_for_launcher(page)
	page.wait_for_function("!document.getElementById('luanti-play-button').disabled")


def scenario_install(context: BrowserContext, base: str, fake: dict, shots: Path | None) -> dict:
	configure(context, fake["api"], fake["relay"])
	page, console, errors = open_page(context, base)
	offer(page, "game", "tester/tiny_game")
	details = page.locator("#luanti-content-details")
	for text in ("MIT, CC-BY-SA-4.0", "violence", "Nothing else", "1 KB"):
		expect(details).to_contain_text(text)
	if shots:
		page.screenshot(path=shots / "content-details.png")
	assert page.evaluate(STORED) == [], "looking at a package installed it"
	page.click("#luanti-dialog-cancel")
	assert page.evaluate(STORED) == []

	offer(page, "game", "tester/tiny_game")
	page.click("#luanti-dialog-confirm")
	expect(page.locator("#luanti-content-status")).to_contain_text("Installed Tiny Game")
	if shots:
		page.screenshot(path=shots / "content-panel.png")
	page.click("#luanti-content-close")
	expect(page.locator("#luanti-game")).to_have_value("luanti_web")  # Installing does not switch games.
	page.select_option("#luanti-game", label="Tiny Game")
	begun = start(page, console)
	wait_for_line(page, console, begun, r"\[tiny_base\] loaded")
	assert not page.evaluate("FS.analyzePath('/home/web_user/.luanti/games/tiny').exists")
	wait_for_saves(page, f"{WORLDS}/{WORLD}/map.sqlite")

	# Again after a reload, now with a mod and what it needs.
	reload(page)
	page.select_option("#luanti-game", "tiny")
	offer(page, "mod", "tester/tiny_probe")
	expect(details).to_contain_text("Tiny Helper by tester")
	page.click("#luanti-dialog-confirm")
	expect(page.locator("#luanti-dialog-title")).to_have_text("Install Tiny Probe anyway?")
	assert page.evaluate(STORED) == ["tester/tiny_game@1"], "stored before the player agreed"
	page.click("#luanti-dialog-confirm")
	expect(page.locator("#luanti-content-status")).to_contain_text("Installed Tiny Probe")
	page.click("#luanti-content-close")
	assert "load_mod" not in read(page, f"{WORLDS}/{WORLD}/world.mt"), "a mod was turned on without a click"
	page.click(f'.world-entry[data-world="{WORLD}"] summary')
	page.click(f'.world-entry[data-world="{WORLD}"] button[data-action="mods"]')
	helper = page.locator('#luanti-dialog input[data-package="tester/tiny_helper"]')
	expect(helper).not_to_be_checked()
	page.check('#luanti-dialog input[data-package="tester/tiny_probe"]')
	expect(helper).to_be_checked()
	if shots:
		page.screenshot(path=shots / "content-world-mods.png")
	page.click("#luanti-dialog-confirm")
	expect(page.locator("#luanti-dialog")).not_to_be_visible()
	begun = start(page, console)
	probe = wait_for_line(page, console, begun, r"\[tiny_probe\] (.*)").group(1)
	assert probe.startswith("insecure=false write=false read=false execute=false jit=false helper=1"), probe
	wait_for_saves(page, f"{WORLDS}/{WORLD}/map.sqlite")

	# Offline, from the service worker's shell and the stored zips.
	page.evaluate("navigator.serviceWorker.ready.then(() => true)")
	reload(page)
	page.wait_for_function("!!navigator.serviceWorker.controller")
	context.set_offline(True)
	reload(page)
	page.select_option("#luanti-game", "tiny")
	begun = start(page, console)
	wait_for_line(page, console, begun, r"\[tiny_probe\] insecure=false")
	context.set_offline(False)

	# A newer release, then removal.
	reload(page)
	page.request.get(fake["api"] + "release?id=tester/tiny_helper&release=2")
	browse(page, "installed")
	page.get_by_role("button", name="Check for updates").click()
	page.get_by_role("button", name="Update", exact=True).click()
	expect(details.locator("dl")).to_be_visible()
	page.click("#luanti-dialog-confirm")
	expect(page.locator("#luanti-content-status")).to_contain_text("Installed Tiny Helper")
	assert page.evaluate(STORED) == ["tester/tiny_game@1", "tester/tiny_helper@2", "tester/tiny_probe@1"]

	def remove(package: str, warning: str) -> None:
		page.click(f'#luanti-content button.is-remove[data-package="{package}"]')
		expect(page.locator("#luanti-dialog-body")).to_contain_text(warning)
		page.click("#luanti-dialog-confirm")
		expect(page.locator("#luanti-content-status")).to_contain_text("Removed")
	remove("tester/tiny_helper", "tiny (also turns off Tiny Probe")
	assert "load_mod_tiny_probe = false" in read(page, f"{WORLDS}/{WORLD}/world.mt")
	remove("tester/tiny_probe", "No world uses it")
	remove("tester/tiny_game", "Its worlds stay in this browser")
	reload(page)
	assert page.evaluate(STORED) == []
	assert "tiny" not in page.eval_on_selector_all("#luanti-game option", "all => all.map((option) => option.value)")
	assert page.evaluate(f"FS.analyzePath('{WORLDS}/{WORLD}/world.mt').exists"), "removing a game removed its world"
	check_draws(console)
	assert not errors, errors
	page.close()
	return {"probe": probe}


def scenario_refusals(context: BrowserContext, base: str, fake: dict, shots: Path | None) -> dict:
	configure(context, fake["api"], fake["relay"])
	# Set before the page stores anything: Chrome remembers how much was left. Its
	# navigator.storage.estimate() does not show it, so this is the write that fails.
	context.new_cdp_session(context.pages[0]).send("Storage.overrideQuotaForOrigin",
		{"origin": base.rsplit("/", 1)[0], "quotaSize": 5_000_000})
	page, _, errors = open_page(context, base)
	offer(page, "mod", "tester/tiny_helper")
	page.click("#luanti-dialog-confirm")
	expect(page.locator("#luanti-content-status")).to_contain_text("Installed Tiny Helper")
	stored = page.evaluate(STORED)
	assert stored == ["tester/tiny_helper@1"], stored
	files = "JSON.stringify(Module.luantiWorlds._files.walk('/home/web_user/.luanti', '').map((file) => [file.rel, file.size]))"
	before = page.evaluate(files)
	seen = {}

	def refused(package: str, reason: str) -> None:
		offer(page, "mod", package)
		page.click("#luanti-dialog-confirm")
		error = page.locator("#luanti-dialog-error")
		expect(error).to_be_visible()
		expect(error).to_contain_text(reason)
		seen[package] = error.inner_text()
		if shots:
			page.screenshot(path=shots / f"content-{package.split('/')[1]}.png")
		page.click("#luanti-dialog-cancel")
		assert page.evaluate(STORED) == stored, package
		assert page.evaluate(files) == before, package

	refused("tester/climber", "points outside")
	refused("tester/large", "the most this page installs")
	refused("tester/cut", "was cut off")
	refused("tester/orphan", "needs the mod “nowhere”")
	refused("tester/liar", "needs the mod “nowhere”")

	refused("tester/heavy", "not enough browser storage")
	assert not errors, errors
	page.close()
	return seen


def scenario_norelay(context: BrowserContext, base: str, fake: dict, shots: Path | None) -> dict:
	seen = {}
	for name, relay in (("none", ""), ("off", fake["off"])):
		page = context.new_page()
		requests: list[str] = []
		page.on("request", lambda request: requests.append(urlsplit(request.url).path))
		page.add_init_script("Object.defineProperty(window, 'LUANTI_WEB_CONFIG', {value: " + json.dumps(
			{"proxies": [], "contentdbUrl": fake["api"], "contentRelay": relay}) + ", writable: false})")
		page.goto(base, wait_until="domcontentloaded")
		wait_for_launcher(page)
		page.wait_for_function("!document.getElementById('luanti-play-button').disabled")
		games = page.eval_on_selector_all("#luanti-game option", "all => all.map((option) => [option.value, option.textContent])")
		config = json.loads((HERE / "packages.json").read_text())
		assert games == [[game, config["packages"][game]["label"]] for game in config["games"]], games
		early = [path for path in requests if "/content/" in path or "contentdb" in path or path.startswith("/api/")]
		assert not early, f"fetched before the panel was opened: {early}"
		offer(page, "game", "tester/tiny_game")
		notice = page.locator("#luanti-content-notice")
		expect(notice).to_be_visible()
		seen[name] = notice.inner_text()
		expect(page.locator("#luanti-dialog-confirm")).not_to_be_visible()
		if shots:
			page.screenshot(path=shots / f"content-norelay-{name}.png")
		page.close()
	assert "no download relay" in seen["none"] and "does not relay" in seen["off"], seen
	return seen


SCENARIOS = {"install": scenario_install, "refusals": scenario_refusals, "norelay": scenario_norelay}


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--directory", type=Path, default=Path("build-wasm/bin"))
	parser.add_argument("--browser", type=Path)
	parser.add_argument("--scenario", choices=(*SCENARIOS, "all"), default="all")
	parser.add_argument("--artifacts", type=Path, help="write screenshots here")
	args = parser.parse_args()
	if args.artifacts:
		args.artifacts.mkdir(parents=True, exist_ok=True)
	server = create_server(args.directory.resolve(), "127.0.0.1", 0, quiet=True)
	threading.Thread(target=server.serve_forever, daemon=True).start()
	origin = f"http://127.0.0.1:{server.server_address[1]}"
	try:
		with contentdb(origin) as fake, sync_playwright() as playwright:
			for name, scenario in SCENARIOS.items():
				if args.scenario not in (name, "all"):
					continue
				started = time.monotonic()
				with tempfile.TemporaryDirectory(prefix="luanti-content-") as profile:
					# On disk: IndexedDB of an incognito profile has no quota to run into.
					context = playwright.chromium.launch_persistent_context(profile, headless=True,
						executable_path=str(args.browser) if args.browser else None,
						viewport={"width": 1000, "height": 760},
						args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"])
					context.set_default_timeout(60_000)
					try:
						result = scenario(context, f"{origin}/luanti.html", fake, args.artifacts)
					except BaseException:
						if args.artifacts:
							context.pages[-1].screenshot(path=args.artifacts / f"failed-content-{name}.png")
						raise
					finally:
						context.close()
				print(f"content {name}: passed in {time.monotonic() - started:.0f} s: {json.dumps(result, ensure_ascii=False)}", flush=True)
	finally:
		server.shutdown()
	return 0


if __name__ == "__main__":
	raise SystemExit(main())
